#!/usr/bin/env node
/**
 * Stages 100% self-hosted Google Gemma 3 + Hybrid RAG assets for zero-CDN, Cloud-Run-safe offline operation:
 * 1. Google Gemma 3 1B-IT (onnx-community/gemma-3-1b-it-ONNX, 4-bit q4) -> public/models/gemma-3-1b-it-ONNX/
 *    - Splits ~859 MB model_q4.onnx_data into <= 16.0 MB shards (shards/part-XX.bin) so every HTTP response
 *      stays well under Cloud Run's 32 MB buffered HTTP/1 limit and streams cleanly into OPFS.
 * 2. all-MiniLM-L6-v2 INT8 quantized ONNX embedder -> public/models/all-MiniLM-L6-v2/
 * 3. ONNX Runtime Web WASM binaries (asyncify + jsep) -> public/wasm/
 * 4. Universal OffgridPWA PWA icons (SVG + 192x192 & 512x512 PNGs) -> public/icons/
 */

import fs from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const EMBEDDER_HF_BASE = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main';
const EMBEDDER_FILES = [
  { rel: 'config.json', minBytes: 400 },
  { rel: 'tokenizer.json', minBytes: 400_000 },
  { rel: 'tokenizer_config.json', minBytes: 200 },
  { rel: 'special_tokens_map.json', minBytes: 50 },
  { rel: 'onnx/model_quantized.onnx', minBytes: 20_000_000 },
];

const GEMMA_HF_BASE = 'https://huggingface.co/onnx-community/gemma-3-1b-it-ONNX/resolve/main';
const GEMMA_SMALL_FILES = [
  { rel: 'config.json', minBytes: 500 },
  { rel: 'generation_config.json', minBytes: 50 },
  { rel: 'tokenizer.json', minBytes: 15_000_000 },
  { rel: 'tokenizer_config.json', minBytes: 500 },
  { rel: 'special_tokens_map.json', minBytes: 100 },
  { rel: 'chat_template.jinja', minBytes: 200 },
  { rel: 'onnx/model_q4.onnx', minBytes: 150_000 },
];

const GEMMA_DATA_REL = 'onnx/model_q4.onnx_data';
const GEMMA_DATA_MIN_BYTES = 800_000_000;
const SHARD_CHUNK_BYTES = 16_000_000; // 16.0 MB per shard (< 32 MB Cloud Run HTTP/1 cap)

function encodeVarint(val) {
  const bytes = [];
  let v = BigInt.asUintN(64, BigInt(val));
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return { value: result, nextOffset: pos };
}

function encodeTag(fieldNumber, wireType) {
  return encodeVarint((fieldNumber << 3) | wireType);
}

function encodeBytesField(fieldNumber, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([encodeTag(fieldNumber, 2), encodeVarint(b.length), b]);
}

function encodeIntAttribute(name, intVal) {
  return Buffer.concat([
    encodeBytesField(1, name),
    encodeTag(3, 0),
    encodeVarint(intVal),
    encodeTag(20, 0),
    encodeVarint(2),
  ]);
}

function encodeNodeProto({ inputs, outputs, name, opType, attrs = [] }) {
  const parts = [];
  for (const inp of inputs) parts.push(encodeBytesField(1, inp));
  for (const out of outputs) parts.push(encodeBytesField(2, out));
  if (name) parts.push(encodeBytesField(3, name));
  parts.push(encodeBytesField(4, opType));
  for (const attr of attrs) parts.push(encodeBytesField(5, attr));
  return Buffer.concat(parts);
}

function encodeTensorProto({ name, dims, dataType, rawData }) {
  const parts = [];
  for (const d of dims) {
    parts.push(encodeTag(1, 0), encodeVarint(d));
  }
  parts.push(encodeTag(2, 0), encodeVarint(dataType));
  parts.push(encodeBytesField(8, name));
  parts.push(encodeBytesField(9, rawData));
  return Buffer.concat(parts);
}

/**
 * Replaces the single WebGPU-only GatherBlockQuantized node (/model/embed_tokens/Gather_Quant)
 * in Gemma 3 1B model_q4.onnx with bit-for-bit equivalent standard ONNX Gather+LUT+Reshape+Sub+Mul
 * operators so the exact 4-bit model runs universally on BOTH WASM SIMD CPU and WebGPU!
 */
function patchGemmaQ4EmbedGatherForWasm(modelOnnxBuffer) {
  if (
    !modelOnnxBuffer.includes(Buffer.from('GatherBlockQuantized')) &&
    modelOnnxBuffer.includes(Buffer.from('/model/embed_tokens/lut_u4_pair'))
  ) {
    return modelOnnxBuffer;
  }

  const modelParts = [];
  let offset = 0;
  let patchedCount = 0;

  while (offset < modelOnnxBuffer.length) {
    const tagStart = offset;
    const { value: tagVal, nextOffset: afterTag } = readVarint(modelOnnxBuffer, offset);
    const fieldNum = Number(tagVal >> 3n);
    const wireType = Number(tagVal & 7n);

    if (wireType === 2) {
      const { value: lenVal, nextOffset: payloadStart } = readVarint(modelOnnxBuffer, afterTag);
      const payloadEnd = payloadStart + Number(lenVal);
      const payload = modelOnnxBuffer.subarray(payloadStart, payloadEnd);

      if (fieldNum === 7) {
        const graphParts = [];
        let gOff = 0;
        while (gOff < payload.length) {
          const gFieldStart = gOff;
          const { value: gTag, nextOffset: gAfterTag } = readVarint(payload, gOff);
          const gFieldNum = Number(gTag >> 3n);
          const gWire = Number(gTag & 7n);

          if (gWire === 2) {
            const { value: gLen, nextOffset: gPayStart } = readVarint(payload, gAfterTag);
            const gPayEnd = gPayStart + Number(gLen);
            const gPay = payload.subarray(gPayStart, gPayEnd);

            if (gFieldNum === 1 && gPay.includes(Buffer.from('GatherBlockQuantized'))) {
              patchedCount++;
              const replacementNodes = [
                encodeNodeProto({
                  name: '/model/embed_tokens/Gather_q_bytes',
                  opType: 'Gather',
                  inputs: ['model_embed_tokens_weight_quant', 'input_ids'],
                  outputs: ['/model/embed_tokens/q_bytes'],
                  attrs: [encodeIntAttribute('axis', 0)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Cast_q_idx',
                  opType: 'Cast',
                  inputs: ['/model/embed_tokens/q_bytes'],
                  outputs: ['/model/embed_tokens/q_idx'],
                  attrs: [encodeIntAttribute('to', 6)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Gather_q_lut',
                  opType: 'Gather',
                  inputs: ['/model/embed_tokens/lut_u4_pair', '/model/embed_tokens/q_idx'],
                  outputs: ['/model/embed_tokens/q_pairs'],
                  attrs: [encodeIntAttribute('axis', 0)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Reshape_q_blocks',
                  opType: 'Reshape',
                  inputs: ['/model/embed_tokens/q_pairs', '/model/embed_tokens/shape_blocks'],
                  outputs: ['/model/embed_tokens/q_blocks'],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Gather_z_bytes',
                  opType: 'Gather',
                  inputs: ['model_embed_tokens_weight_zp', 'input_ids'],
                  outputs: ['/model/embed_tokens/z_bytes'],
                  attrs: [encodeIntAttribute('axis', 0)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Cast_z_idx',
                  opType: 'Cast',
                  inputs: ['/model/embed_tokens/z_bytes'],
                  outputs: ['/model/embed_tokens/z_idx'],
                  attrs: [encodeIntAttribute('to', 6)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Gather_z_lut',
                  opType: 'Gather',
                  inputs: ['/model/embed_tokens/lut_u4_pair', '/model/embed_tokens/z_idx'],
                  outputs: ['/model/embed_tokens/z_pairs'],
                  attrs: [encodeIntAttribute('axis', 0)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Reshape_z_blocks',
                  opType: 'Reshape',
                  inputs: ['/model/embed_tokens/z_pairs', '/model/embed_tokens/shape_36_1'],
                  outputs: ['/model/embed_tokens/z_blocks'],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Gather_scales',
                  opType: 'Gather',
                  inputs: ['model_embed_tokens_weight_scales', 'input_ids'],
                  outputs: ['/model/embed_tokens/s_raw'],
                  attrs: [encodeIntAttribute('axis', 0)],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Reshape_s_blocks',
                  opType: 'Reshape',
                  inputs: ['/model/embed_tokens/s_raw', '/model/embed_tokens/shape_36_1'],
                  outputs: ['/model/embed_tokens/s_blocks'],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Sub_q_z',
                  opType: 'Sub',
                  inputs: ['/model/embed_tokens/q_blocks', '/model/embed_tokens/z_blocks'],
                  outputs: ['/model/embed_tokens/diff_blocks'],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Mul_deq',
                  opType: 'Mul',
                  inputs: ['/model/embed_tokens/diff_blocks', '/model/embed_tokens/s_blocks'],
                  outputs: ['/model/embed_tokens/deq_blocks'],
                }),
                encodeNodeProto({
                  name: '/model/embed_tokens/Reshape_out',
                  opType: 'Reshape',
                  inputs: ['/model/embed_tokens/deq_blocks', '/model/embed_tokens/shape_1152'],
                  outputs: ['/model/embed_tokens/Gather/output_0'],
                }),
              ];
              for (const rn of replacementNodes) {
                graphParts.push(encodeBytesField(1, rn));
              }
            } else {
              graphParts.push(payload.subarray(gFieldStart, gPayEnd));
            }
            gOff = gPayEnd;
          } else if (gWire === 0) {
            const { nextOffset: gEnd } = readVarint(payload, gAfterTag);
            graphParts.push(payload.subarray(gFieldStart, gEnd));
            gOff = gEnd;
          } else if (gWire === 1) {
            graphParts.push(payload.subarray(gFieldStart, gAfterTag + 8));
            gOff = gAfterTag + 8;
          } else if (gWire === 5) {
            graphParts.push(payload.subarray(gFieldStart, gAfterTag + 4));
            gOff = gAfterTag + 4;
          } else {
            throw new Error(`Unexpected wireType ${gWire} in GraphProto`);
          }
        }

        const lutFloat = new Float32Array(256 * 2);
        for (let b = 0; b < 256; b++) {
          lutFloat[b * 2] = b & 0x0f;
          lutFloat[b * 2 + 1] = (b >> 4) & 0x0f;
        }
        const i64 = (arr) => {
          const buf = Buffer.alloc(arr.length * 8);
          arr.forEach((v, idx) => buf.writeBigInt64LE(BigInt(v), idx * 8));
          return buf;
        };

        const newInits = [
          encodeTensorProto({
            name: '/model/embed_tokens/lut_u4_pair',
            dims: [256, 2],
            dataType: 1,
            rawData: Buffer.from(lutFloat.buffer),
          }),
          encodeTensorProto({
            name: '/model/embed_tokens/shape_blocks',
            dims: [4],
            dataType: 7,
            rawData: i64([0, 0, 36, 32]),
          }),
          encodeTensorProto({
            name: '/model/embed_tokens/shape_36_1',
            dims: [4],
            dataType: 7,
            rawData: i64([0, 0, 36, 1]),
          }),
          encodeTensorProto({
            name: '/model/embed_tokens/shape_1152',
            dims: [3],
            dataType: 7,
            rawData: i64([0, 0, 1152]),
          }),
        ];
        for (const initProto of newInits) {
          graphParts.push(encodeBytesField(5, initProto));
        }

        modelParts.push(encodeBytesField(7, Buffer.concat(graphParts)));
      } else {
        modelParts.push(modelOnnxBuffer.subarray(tagStart, payloadEnd));
      }
      offset = payloadEnd;
    } else if (wireType === 0) {
      const { nextOffset: endPos } = readVarint(modelOnnxBuffer, afterTag);
      modelParts.push(modelOnnxBuffer.subarray(tagStart, endPos));
      offset = endPos;
    } else if (wireType === 1) {
      modelParts.push(modelOnnxBuffer.subarray(tagStart, afterTag + 8));
      offset = afterTag + 8;
    } else if (wireType === 5) {
      modelParts.push(modelOnnxBuffer.subarray(tagStart, afterTag + 4));
      offset = afterTag + 4;
    } else {
      throw new Error(`Unexpected wireType ${wireType} in ModelProto`);
    }
  }

  if (patchedCount !== 1) {
    throw new Error(`Expected 1 GatherBlockQuantized node in model_q4.onnx, found ${patchedCount}`);
  }
  return Buffer.concat(modelParts);
}

async function downloadSmallFile(url, destPath, minBytes) {
  if (existsSync(destPath)) {
    const st = await fs.stat(destPath);
    if (st.size >= minBytes) {
      console.log(
        `[model] Cached (${(st.size / 1e6).toFixed(2)} MB): ${path.relative(ROOT, destPath)}`
      );
      return st.size;
    }
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  console.log(`[model] Downloading ${url} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < minBytes) {
    throw new Error(`Downloaded file ${url} too small: ${buf.byteLength} < ${minBytes}`);
  }
  await fs.writeFile(destPath, buf);
  console.log(
    `[model] Saved (${(buf.byteLength / 1e6).toFixed(2)} MB): ${path.relative(ROOT, destPath)}`
  );
  return buf.byteLength;
}

async function splitFileIntoShards(sourceFilePath, shardsDir, manifestPath) {
  await fs.rm(shardsDir, { recursive: true, force: true });
  await fs.mkdir(shardsDir, { recursive: true });

  const stat = await fs.stat(sourceFilePath);
  const totalBytes = stat.size;
  if (totalBytes < GEMMA_DATA_MIN_BYTES) {
    throw new Error(`Gemma data file too small: ${totalBytes}`);
  }

  const shards = [];
  let shardIdx = 0;
  let shardWritten = 0;
  let currentWriter = null;
  let currentHash = null;
  let currentFileName = '';

  const openNextShard = () => {
    currentFileName = `part-${String(shardIdx).padStart(2, '0')}.bin`;
    currentWriter = createWriteStream(path.join(shardsDir, currentFileName));
    currentHash = crypto.createHash('sha256');
    shardWritten = 0;
  };

  const closeCurrentShard = async () => {
    if (!currentWriter) return;
    await new Promise((resolve, reject) => {
      currentWriter.end((err) => (err ? reject(err) : resolve()));
    });
    shards.push({
      index: shardIdx,
      fileName: currentFileName,
      url: `/api/gemma-shards/${shardIdx}`,
      staticPath: `/models/gemma-3-1b-it-ONNX/shards/${currentFileName}`,
      byteLength: shardWritten,
      sha256Prefix: currentHash.digest('hex').slice(0, 16),
    });
    shardIdx++;
    currentWriter = null;
  };

  openNextShard();

  const rs = createReadStream(sourceFilePath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of rs) {
    let offset = 0;
    while (offset < chunk.length) {
      const spaceLeft = SHARD_CHUNK_BYTES - shardWritten;
      const sliceLen = Math.min(spaceLeft, chunk.length - offset);
      const slice = chunk.subarray(offset, offset + sliceLen);

      if (!currentWriter.write(slice)) {
        await new Promise((resolve) => currentWriter.once('drain', resolve));
      }
      currentHash.update(slice);
      shardWritten += sliceLen;
      offset += sliceLen;

      if (shardWritten === SHARD_CHUNK_BYTES) {
        await closeCurrentShard();
        openNextShard();
      }
    }
  }

  if (shardWritten > 0) {
    await closeCurrentShard();
  } else if (currentWriter) {
    const emptyPath = path.join(shardsDir, currentFileName);
    await new Promise((resolve) => currentWriter.end(resolve));
    await fs.rm(emptyPath, { force: true });
  }

  const summed = shards.reduce((acc, s) => acc + s.byteLength, 0);
  if (summed !== totalBytes) {
    throw new Error(`Shard byte sum mismatch: ${summed} !== ${totalBytes}`);
  }

  const manifest = {
    modelId: 'gemma-3-1b-it-ONNX',
    displayName: 'Google Gemma 3 1B-IT',
    dtype: 'q4',
    targetCachePath: '/models/gemma-3-1b-it-ONNX/onnx/model_q4.onnx_data',
    totalDataBytes: totalBytes,
    shardMaxBytes: SHARD_CHUNK_BYTES,
    shardCount: shards.length,
    shards,
  };

  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(
    `[gemma-shards] Split ${(totalBytes / 1e6).toFixed(2)} MB into ${shards.length} shards (<= 16.0 MB each)`
  );
  return manifest;
}

async function stageGemmaShards(gemmaDir) {
  const shardsDir = path.join(gemmaDir, 'shards');
  const manifestPath = path.join(gemmaDir, 'shard-manifest.json');

  // Check if already validly sharded on disk
  if (existsSync(manifestPath) && existsSync(shardsDir)) {
    try {
      const existing = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      if (
        existing &&
        existing.dtype === 'q4' &&
        existing.totalDataBytes >= GEMMA_DATA_MIN_BYTES &&
        Array.isArray(existing.shards) &&
        existing.shards.length > 0
      ) {
        let verifiedBytes = 0;
        let allPresent = true;
        for (const s of existing.shards) {
          const sp = path.join(shardsDir, s.fileName);
          if (!existsSync(sp)) {
            allPresent = false;
            break;
          }
          const st = await fs.stat(sp);
          if (st.size !== s.byteLength) {
            allPresent = false;
            break;
          }
          verifiedBytes += st.size;
        }
        if (allPresent && verifiedBytes === existing.totalDataBytes) {
          console.log(
            `[gemma-shards] Verified existing ${existing.shards.length} shards (${(verifiedBytes / 1e6).toFixed(2)} MB)`
          );
          return existing;
        }
      }
    } catch {
      // Re-stage below
    }
  }

  const tempDataPath = path.join(gemmaDir, GEMMA_DATA_REL);
  await fs.mkdir(path.dirname(tempDataPath), { recursive: true });

  let needDownload = true;
  if (existsSync(tempDataPath)) {
    const st = await fs.stat(tempDataPath);
    if (st.size >= GEMMA_DATA_MIN_BYTES) {
      needDownload = false;
      console.log(
        `[gemma-shards] Using staged weights (${(st.size / 1e6).toFixed(2)} MB) at ${path.relative(ROOT, tempDataPath)}`
      );
    }
  }

  if (needDownload) {
    const dataUrl = `${GEMMA_HF_BASE}/${GEMMA_DATA_REL}`;
    console.log(`[gemma-shards] Streaming ${dataUrl} to disk ...`);
    const res = await fetch(dataUrl, { redirect: 'follow' });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to stream ${dataUrl}: HTTP ${res.status}`);
    }
    await streamPipeline(Readable.fromWeb(res.body), createWriteStream(tempDataPath));
  }

  const manifest = await splitFileIntoShards(tempDataPath, shardsDir, manifestPath);
  // Remove monolithic >500MB file so Docker image & dist/client only store the 16MB shards once
  await fs.rm(tempDataPath, { force: true });
  return manifest;
}

async function stageWasmFiles() {
  const wasmDestDir = path.join(ROOT, 'public', 'wasm');
  await fs.rm(wasmDestDir, { recursive: true, force: true });
  await fs.mkdir(wasmDestDir, { recursive: true });

  const candidates = [
    {
      name: 'ort-wasm-simd-threaded.asyncify.mjs',
      sources: [
        path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs'),
      ],
    },
    {
      name: 'ort-wasm-simd-threaded.asyncify.wasm',
      sources: [
        path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'),
      ],
    },
    {
      name: 'ort-wasm-simd-threaded.jsep.mjs',
      sources: [
        path.join(
          ROOT,
          'node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs'
        ),
        path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs'),
      ],
    },
    {
      name: 'ort-wasm-simd-threaded.jsep.wasm',
      sources: [
        path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm'),
      ],
    },
  ];

  const manifest = [];
  for (const item of candidates) {
    const src = item.sources.find((p) => existsSync(p));
    if (!src) {
      throw new Error(`Missing ONNX WASM file ${item.name} in node_modules`);
    }
    const dst = path.join(wasmDestDir, item.name);
    await fs.copyFile(src, dst);
    const st = await fs.stat(dst);
    manifest.push({ path: `/wasm/${item.name}`, size: st.size });
    console.log(`[wasm] Staged ${item.name} (${(st.size / 1e6).toFixed(2)} MB)`);
  }
  return manifest;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconPng(size, maskable = false) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const pad = maskable ? 0 : size * 0.06;
  const cornerR = maskable ? 0 : size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      let insideBg = true;
      if (!maskable) {
        const minC = pad + cornerR;
        const maxC = size - 1 - pad - cornerR;
        if (x < pad || x > size - 1 - pad || y < pad || y > size - 1 - pad) {
          insideBg = false;
        } else {
          const dx = x < minC ? minC - x : x > maxC ? x - maxC : 0;
          const dy = y < minC ? minC - y : y > maxC ? y - maxC : 0;
          if (dx * dx + dy * dy > cornerR * cornerR) {
            insideBg = false;
          }
        }
      }

      if (!insideBg) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Deep civic slate-navy gradient background
      const t = y / size;
      let r = Math.round(18 + t * 14);
      let g = Math.round(42 + t * 22);
      let b = Math.round(86 + t * 44);

      const scale = size * (maskable ? 0.28 : 0.34);
      const nx = (x - cx) / scale;
      const ny = (y - cy) / scale;

      // Clean geometric open-book + bookmark emblem (matches scripts/stage-assets.mjs)
      const inLeftPage = nx >= -0.82 && nx <= -0.06 && ny >= -0.58 && ny <= 0.66;
      const inRightPage = nx >= 0.06 && nx <= 0.82 && ny >= -0.58 && ny <= 0.66;
      const inSpine = Math.abs(nx) < 0.06 && ny >= -0.50 && ny <= 0.66;

      if (inLeftPage || inRightPage || inSpine) {
        r = 248;
        g = 250;
        b = 253;

        if (inSpine) {
          r = 203;
          g = 213;
          b = 225;
        }

        if (nx >= 0.32 && nx <= 0.56 && ny >= -0.58 && ny <= -0.02) {
          r = 22;
          g = 128;
          b = 104;
        }

        const onLeftLine =
          nx >= -0.64 &&
          nx <= -0.22 &&
          ((ny >= -0.28 && ny <= -0.18) ||
            (ny >= -0.02 && ny <= 0.08) ||
            (ny >= 0.24 && ny <= 0.34));
        if (onLeftLine) {
          r = 29;
          g = 78;
          b = 152;
        }
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function generateIcons() {
  const iconDir = path.join(ROOT, 'public', 'icons');
  await fs.mkdir(iconDir, { recursive: true });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="none">
  <rect x="12" y="12" width="232" height="232" rx="52" fill="#173B75"/>
  <path d="M56 76C56 68 62 62 70 62H118C123 62 128 66 128 72V188C128 182 122 178 116 178H70C62 178 56 172 56 164V76Z" fill="#F8FAFC"/>
  <path d="M200 76C200 68 194 62 186 62H138C133 62 128 66 128 72V188C128 182 134 178 140 178H186C194 178 200 172 200 164V76Z" fill="#F8FAFC"/>
  <rect x="125" y="70" width="6" height="114" fill="#CBD5E1"/>
  <path d="M154 62H176V116L165 106L154 116V62Z" fill="#168068"/>
  <rect x="74" y="92" width="38" height="10" rx="5" fill="#1D4E98"/>
  <rect x="74" y="114" width="38" height="10" rx="5" fill="#1D4E98"/>
  <rect x="74" y="136" width="28" height="10" rx="5" fill="#64748B"/>
  <rect x="144" y="136" width="38" height="10" rx="5" fill="#1D4E98"/>
</svg>
`;

  await fs.writeFile(path.join(iconDir, 'icon.svg'), svg, 'utf8');
  await fs.writeFile(path.join(iconDir, 'icon-192.png'), renderIconPng(192, false));
  await fs.writeFile(path.join(iconDir, 'icon-512.png'), renderIconPng(512, false));
  await fs.writeFile(path.join(iconDir, 'icon-maskable-512.png'), renderIconPng(512, true));
  console.log('[icons] Generated icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png');
}

async function main() {
  // Stage 1: Hybrid RAG Semantic Embedder (all-MiniLM-L6-v2)
  const embedderDir = path.join(ROOT, 'public', 'models', 'all-MiniLM-L6-v2');
  const embedderFiles = [];
  for (const f of EMBEDDER_FILES) {
    const dest = path.join(embedderDir, f.rel);
    const size = await downloadSmallFile(`${EMBEDDER_HF_BASE}/${f.rel}`, dest, f.minBytes);
    embedderFiles.push({ path: `/models/all-MiniLM-L6-v2/${f.rel}`, size });
  }

  // Stage 2: Google Gemma 3 1B-IT Generative Chat LLM (q4 — WASM SIMD & WebGPU universal)
  const gemmaDir = path.join(ROOT, 'public', 'models', 'gemma-3-1b-it-ONNX');
  await fs.rm(path.join(gemmaDir, 'onnx', 'model_uint8.onnx'), { force: true });
  const gemmaSmallManifest = [];
  for (const f of GEMMA_SMALL_FILES) {
    const dest = path.join(gemmaDir, f.rel);
    const size = await downloadSmallFile(`${GEMMA_HF_BASE}/${f.rel}`, dest, f.minBytes);
    gemmaSmallManifest.push({ path: `/models/gemma-3-1b-it-ONNX/${f.rel}`, size });
  }

  // Patch /model/embed_tokens/Gather_Quant -> standard ONNX Gather+LUT+Reshape+Sub+Mul for WASM + WebGPU compatibility
  const q4GraphPath = path.join(gemmaDir, 'onnx', 'model_q4.onnx');
  const rawGraph = await fs.readFile(q4GraphPath);
  const patchedGraph = patchGemmaQ4EmbedGatherForWasm(rawGraph);
  await fs.writeFile(q4GraphPath, patchedGraph);
  const q4Entry = gemmaSmallManifest.find((e) => e.path.endsWith('/onnx/model_q4.onnx'));
  if (q4Entry) q4Entry.size = patchedGraph.byteLength;
  console.log(
    `[model] Patched model_q4.onnx for universal WASM SIMD + WebGPU compatibility (${(patchedGraph.byteLength / 1e3).toFixed(1)} KB)`
  );

  const gemmaShardManifest = await stageGemmaShards(gemmaDir);
  const wasmManifest = await stageWasmFiles();
  await generateIcons();

  const totalEmbedderBytes = embedderFiles.reduce((a, x) => a + x.size, 0);
  const totalGemmaSmallBytes = gemmaSmallManifest.reduce((a, x) => a + x.size, 0);
  const totalWasmBytes = wasmManifest.reduce((a, x) => a + x.size, 0);

  const bundleMeta = {
    llmModelId: 'gemma-3-1b-it-ONNX',
    llmDisplayName: 'Google Gemma 3 1B-IT (On-Device Generative LLM)',
    embedderModelId: 'all-MiniLM-L6-v2',
    generatedAt: new Date().toISOString(),
    totalGemmaBytes: totalGemmaSmallBytes + gemmaShardManifest.totalDataBytes,
    totalEmbedderBytes,
    totalWasmBytes,
    gemmaShardCount: gemmaShardManifest.shardCount,
  };

  await fs.writeFile(
    path.join(ROOT, 'public', 'models', 'model-manifest.json'),
    JSON.stringify(bundleMeta, null, 2),
    'utf8'
  );
  console.log(
    `[done] Google Gemma 3 (${(bundleMeta.totalGemmaBytes / 1e6).toFixed(1)} MB across ${bundleMeta.gemmaShardCount} shards) + Embedder (${(totalEmbedderBytes / 1e6).toFixed(1)} MB) + WASM (${(totalWasmBytes / 1e6).toFixed(1)} MB) ready!`
  );
}

main().catch((err) => {
  console.error('[fetch-local-model] FAILED:', err);
  process.exit(1);
});
