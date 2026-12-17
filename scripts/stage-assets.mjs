#!/usr/bin/env node
/**
 * Zero-network local asset stager (`scripts/stage-assets.mjs`).
 * Copies ONNX Runtime Web WASM runtimes from installed `node_modules` into `public/wasm/`
 * and ensures universal OffgridPWA SVG/PNG icons exist under `public/icons/`.
 * Used in Docker builds (`FETCH_LOCAL_MODEL=false`) and CI pipelines without downloading ~900 MB weights.
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function stageWasmFiles() {
  const wasmDestDir = path.join(ROOT, 'public', 'wasm');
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

  let staged = 0;
  for (const item of candidates) {
    const src = item.sources.find((p) => existsSync(p));
    if (!src) continue;
    const dst = path.join(wasmDestDir, item.name);
    await fs.copyFile(src, dst);
    staged += 1;
  }
  console.log(`[stage-assets] Staged ${staged} ONNX WASM runtime file(s) into public/wasm/`);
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

function renderOffgridPWAIconPng(size, maskable = false) {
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
          if (dx * dx + dy * dy > cornerR * cornerR) insideBg = false;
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

      // Clean geometric open-book + compass emblem
      const inLeftPage = nx >= -0.82 && nx <= -0.06 && ny >= -0.58 && ny <= 0.66;
      const inRightPage = nx >= 0.06 && nx <= 0.82 && ny >= -0.58 && ny <= 0.66;
      const inSpine = Math.abs(nx) < 0.06 && ny >= -0.50 && ny <= 0.66;

      if (inLeftPage || inRightPage || inSpine) {
        r = 248;
        g = 250;
        b = 253;

        // Subtle spine crease
        if (inSpine) {
          r = 203;
          g = 213;
          b = 225;
        }

        // Accent bookmark ribbon on upper right page
        if (nx >= 0.32 && nx <= 0.56 && ny >= -0.58 && ny <= -0.02) {
          r = 22;
          g = 128;
          b = 104;
        }

        // Crisp text line bars on left page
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
  await fs.writeFile(path.join(iconDir, 'icon-192.png'), renderOffgridPWAIconPng(192, false));
  await fs.writeFile(path.join(iconDir, 'icon-512.png'), renderOffgridPWAIconPng(512, false));
  await fs.writeFile(
    path.join(iconDir, 'icon-maskable-512.png'),
    renderOffgridPWAIconPng(512, true)
  );
  console.log('[stage-assets] Generated OffgridPWA SVG & PNG icons in public/icons/');
}

async function main() {
  await stageWasmFiles();
  await generateIcons();
}

main().catch((err) => {
  console.error('[stage-assets] FAILED:', err);
  process.exit(1);
});
