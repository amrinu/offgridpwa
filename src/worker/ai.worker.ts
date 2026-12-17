/// <reference lib="webworker" />

import { env, pipeline, TextStreamer } from '@huggingface/transformers';
import {
  enforceGuardrailCompleteness,
  getTokenBudgetForIntent,
} from './intentGuardrail';
import {
  buildGemmaChatMessages,
  expandContextualQuery,
  extractRagMetadata,
  HybridKnowledgeRetriever,
} from './retrievalEngine';
import { DEFAULT_TOPIC_CATEGORIES } from '../data/knowledgePack';
import type { DomainScopeContext } from './intentGuardrail';
import {
  buildGemmaResumeState,
  computeResumableShardPlan,
  DEFAULT_GEMMA_DATA_BYTES,
  DEFAULT_GEMMA_SHARD_COUNT,
  GEMMA_PARTIAL_DIR,
  GEMMA_RESUME_STATE_FILE,
  type GemmaResumeCheckpoint,
} from '../lib/gemmaResumeHelper';
import {
  WEBGPU_QUARANTINE_OPFS_FILE,
  createQuarantineRecord,
  extractErrorMessage,
  formatWorkerErrorForUser,
  isQuarantineActive,
  isWebGpuAdapterSuitable,
  isWebGpuRuntimeFailure,
  type WebGpuAdapterLike,
  type WebGpuQuarantineRecord,
} from '../lib/webgpuRecovery';
import type {
  BrandingConfig,
  ComputeBackend,
  GemmaResumeState,
  GuardrailMode,
  TopicCategory,
  WorkerRequest,
  WorkerResponse,
} from '../types';

declare const self: DedicatedWorkerGlobalScope;

const MODEL_CACHE_NAME = 'transformers-cache';
const LLM_OPFS_DIR = 'offgridpwa-gemma3-weights';
const LLM_OPFS_FILENAME = 'gemma3_1b_model_q4.onnx_data';
const LEGACY_OPFS_FILENAMES = ['model_fp16.onnx_data', 'gemma3_1b_model_uint8.onnx'];
const EMBEDDER_MODEL_ID = 'all-MiniLM-L6-v2';
const GEMMA_MODEL_ID = 'gemma-3-1b-it-ONNX';
const GEMMA_DATA_PATH = '/models/gemma-3-1b-it-ONNX/onnx/model_q4.onnx_data';
const MIN_VALID_GEMMA_BYTES = 800_000_000;

interface ShardManifest {
  totalDataBytes: number;
  shardCount: number;
  shards: Array<{
    index: number;
    fileName: string;
    url: string;
    byteLength: number;
  }>;
}

const REQUIRED_DIRECT_ASSETS: Array<{ path: string; approxBytes: number }> = [
  // Hybrid RAG Embedder (all-MiniLM-L6-v2)
  { path: '/models/all-MiniLM-L6-v2/config.json', approxBytes: 650 },
  { path: '/models/all-MiniLM-L6-v2/tokenizer.json', approxBytes: 711_660 },
  { path: '/models/all-MiniLM-L6-v2/tokenizer_config.json', approxBytes: 366 },
  { path: '/models/all-MiniLM-L6-v2/special_tokens_map.json', approxBytes: 125 },
  { path: '/models/all-MiniLM-L6-v2/onnx/model_quantized.onnx', approxBytes: 22_974_000 },
  // Google Gemma 3 1B-IT (q4 — WASM SIMD & WebGPU universal) Metadata & Tokenizer
  { path: '/models/gemma-3-1b-it-ONNX/config.json', approxBytes: 1_975 },
  { path: '/models/gemma-3-1b-it-ONNX/generation_config.json', approxBytes: 244 },
  { path: '/models/gemma-3-1b-it-ONNX/tokenizer.json', approxBytes: 20_323_013 },
  { path: '/models/gemma-3-1b-it-ONNX/tokenizer_config.json', approxBytes: 2_327 },
  { path: '/models/gemma-3-1b-it-ONNX/special_tokens_map.json', approxBytes: 662 },
  { path: '/models/gemma-3-1b-it-ONNX/chat_template.jinja', approxBytes: 1_532 },
  { path: '/models/gemma-3-1b-it-ONNX/onnx/model_q4.onnx', approxBytes: 351_105 },
  // ONNX Runtime Web WASM (asyncify for WASM CPU & jsep for WebGPU)
  { path: '/wasm/ort-wasm-simd-threaded.asyncify.mjs', approxBytes: 53_000 },
  { path: '/wasm/ort-wasm-simd-threaded.asyncify.wasm', approxBytes: 26_860_000 },
  { path: '/wasm/ort-wasm-simd-threaded.jsep.mjs', approxBytes: 46_500 },
  { path: '/wasm/ort-wasm-simd-threaded.jsep.wasm', approxBytes: 28_350_000 },
];

const DIRECT_APPROX_BYTES = REQUIRED_DIRECT_ASSETS.reduce((s, a) => s + a.approxBytes, 0);
const APPROX_GEMMA_DATA_BYTES = 859_106_816;
const TOTAL_BUNDLE_APPROX_BYTES = DIRECT_APPROX_BYTES + APPROX_GEMMA_DATA_BYTES;

const nativeFetch = self.fetch.bind(self);

async function matchInModelCache(cache: Cache, pathname: string): Promise<Response | undefined> {
  const fullUrl = `${self.location.origin}${pathname}`;
  return (await cache.match(fullUrl)) || (await cache.match(pathname));
}

async function getOpfsGemmaFile(): Promise<File | null> {
  try {
    if (!self.navigator?.storage?.getDirectory) return null;
    const root = await self.navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(LLM_OPFS_DIR, { create: false });
    const fh = await dir.getFileHandle(LLM_OPFS_FILENAME, { create: false });
    const file = await fh.getFile();
    if (file.size >= MIN_VALID_GEMMA_BYTES) {
      return file;
    }
  } catch {
    // Not cached yet
  }
  return null;
}

// Intercept /models/* and /wasm/* inside Worker so Transformers.js + ORT load 100% from OPFS + CacheStorage offline
self.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin && parsed.pathname === GEMMA_DATA_PATH) {
      const opfsFile = await getOpfsGemmaFile();
      if (opfsFile) {
        return new Response(opfsFile, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(opfsFile.size),
          },
        });
      }
    }

    if (
      parsed.origin === self.location.origin &&
      (parsed.pathname.startsWith('/models/') ||
        parsed.pathname.startsWith('/wasm/') ||
        parsed.pathname.endsWith('.wasm')) &&
      !parsed.pathname.includes('/shards/part-')
    ) {
      if ('caches' in self) {
        const cache = await self.caches.open(MODEL_CACHE_NAME);
        const cached = await matchInModelCache(cache, parsed.pathname);
        if (cached) {
          return cached.clone();
        }
      }

      try {
        const res = await nativeFetch(parsed.href, {
          ...init,
          credentials: 'same-origin',
        });
        if (
          res.ok &&
          !res.redirected &&
          !res.headers.get('x-goog-iap-generated-response') &&
          'caches' in self &&
          parsed.pathname !== GEMMA_DATA_PATH
        ) {
          const cache = await self.caches.open(MODEL_CACHE_NAME);
          await cache.put(parsed.href, res.clone());
        }
        return res;
      } catch (fetchErr) {
        if ('caches' in self && parsed.pathname.startsWith('/models/')) {
          const cache = await self.caches.open(MODEL_CACHE_NAME);
          const hasGemma = await matchInModelCache(
            cache,
            '/models/gemma-3-1b-it-ONNX/config.json'
          );
          if (hasGemma) {
            return new Response(JSON.stringify({ error: 'Optional model file not present' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        throw fetchErr;
      }
    }
  } catch {
    // Fall through
  }
  return nativeFetch(input, init);
};

// Disable internal SimpleCache writes inside Transformers.js (since our custom env.fetch + OPFS handles >500MB files cleanly!)
env.fetch = self.fetch;
env.allowLocalModels = true;
env.localModelPath = '/models/';
env.allowRemoteModels = false;
env.useBrowserCache = false;
env.useWasmCache = false;
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = `${self.location.origin}/wasm/`;
  const hwThreads = self.navigator?.hardwareConcurrency || 4;
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(8, Math.max(2, hwThreads))
    : 1;
}

const retriever = new HybridKnowledgeRetriever();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let neuralExtractor: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let gemmaGenerator: any = null;
let activeBackend: ComputeBackend = null;
let forceWasmBackend = false;
let webgpuDeviceLost = false;
let monitoredGpuDevice: unknown = null;
let activatingPromise: Promise<void> | null = null;
let activeDownloadAbortCtrl: AbortController | null = null;
let dynamicOffTopicTokenCap = 70;
let dynamicPersonaNote = '';
let dynamicCategories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES;
let dynamicBranding: Pick<BrandingConfig, 'appName' | 'organizationName'> = {
  appName: 'OffgridPWA',
  organizationName: 'Your Organization',
};
let dynamicGuardrailMode: GuardrailMode = 'warm-smart-pivot';
let dynamicAllowedDomainTags: string[] = [];

function currentScopeContext(): DomainScopeContext {
  return {
    appName: dynamicBranding.appName,
    organizationName: dynamicBranding.organizationName,
    categories: dynamicCategories,
    sections: retriever.getSections(),
    allowedDomainTags: dynamicAllowedDomainTags,
    guardrailMode: dynamicGuardrailMode,
  };
}

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function readWebGpuQuarantineFromOpfs(): Promise<boolean> {
  try {
    if (!self.navigator?.storage?.getDirectory) return false;
    const root = await self.navigator.storage.getDirectory();
    const llmDir = await root.getDirectoryHandle(LLM_OPFS_DIR, { create: false });
    const fh = await llmDir.getFileHandle(WEBGPU_QUARANTINE_OPFS_FILE, { create: false });
    const file = await fh.getFile();
    const parsed = JSON.parse(await file.text()) as Partial<WebGpuQuarantineRecord>;
    return isQuarantineActive(parsed, self.navigator?.userAgent || '');
  } catch {
    return false;
  }
}

async function writeWebGpuQuarantineToOpfs(reason: string): Promise<void> {
  try {
    if (!self.navigator?.storage?.getDirectory) return;
    const root = await self.navigator.storage.getDirectory();
    const llmDir = await root.getDirectoryHandle(LLM_OPFS_DIR, { create: true });
    const fh = await llmDir.getFileHandle(WEBGPU_QUARANTINE_OPFS_FILE, { create: true });
    const writable = await fh.createWritable();
    await writable.write(
      JSON.stringify(createQuarantineRecord(reason, self.navigator?.userAgent || ''))
    );
    await writable.close();
  } catch {
    // Non-fatal persistence error; localStorage in host window also tracks quarantine
  }
}

async function disposeGemmaGeneratorSafely(): Promise<void> {
  const gen = gemmaGenerator;
  gemmaGenerator = null;
  activeBackend = null;
  if (gen && typeof gen.dispose === 'function') {
    try {
      await gen.dispose();
    } catch {
      // Ignore dispose errors on lost GPU devices
    }
  }
}

function attachGpuDeviceLostWatcher(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const device = (env.backends?.onnx as any)?.webgpu?.device as
      | { lost?: Promise<{ reason?: string; message?: string }> }
      | undefined;
    if (!device || device === monitoredGpuDevice || !device.lost) return;
    monitoredGpuDevice = device;
    void device.lost.then((info) => {
      webgpuDeviceLost = true;
      forceWasmBackend = true;
      const reason = `GPUDevice lost (${info?.reason || 'unknown'})${info?.message ? `: ${info.message}` : ''}`;
      void writeWebGpuQuarantineToOpfs(reason);
    });
  } catch {
    // Ignore if runtime does not expose device handle
  }
}

async function detectPreferredDevice(): Promise<'webgpu' | 'wasm'> {
  if (forceWasmBackend || webgpuDeviceLost) {
    return 'wasm';
  }
  if (await readWebGpuQuarantineFromOpfs()) {
    forceWasmBackend = true;
    return 'wasm';
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nav = self.navigator as any;
    if (nav && nav.gpu && typeof nav.gpu.requestAdapter === 'function') {
      const adapter = (await nav.gpu.requestAdapter({
        powerPreference: 'high-performance',
      })) as WebGpuAdapterLike | null;
      if (isWebGpuAdapterSuitable(adapter)) {
        return 'webgpu';
      }
    }
  } catch {
    // Fallback to wasm
  }
  return 'wasm';
}

async function isGemmaBundleFullyCached(): Promise<boolean> {
  if (!('caches' in self)) return false;
  try {
    const cache = await self.caches.open(MODEL_CACHE_NAME);
    for (const asset of REQUIRED_DIRECT_ASSETS) {
      const hit = await matchInModelCache(cache, asset.path);
      if (!hit) return false;
    }
    const opfsFile = await getOpfsGemmaFile();
    return Boolean(opfsFile && opfsFile.size >= MIN_VALID_GEMMA_BYTES);
  } catch {
    return false;
  }
}

async function inspectOpfsPartialResumeState(isFullyCached: boolean): Promise<GemmaResumeState> {
  if (isFullyCached) {
    return buildGemmaResumeState({
      completedShards: DEFAULT_GEMMA_SHARD_COUNT,
      totalShards: DEFAULT_GEMMA_SHARD_COUNT,
      downloadedBytes: TOTAL_BUNDLE_APPROX_BYTES,
      totalDataBytes: APPROX_GEMMA_DATA_BYTES,
      directAssetsBytes: DIRECT_APPROX_BYTES,
      isFullyCached: true,
    });
  }

  let totalShards = DEFAULT_GEMMA_SHARD_COUNT;
  let totalDataBytes = APPROX_GEMMA_DATA_BYTES;
  let completedShards = 0;
  let shardBytesOnDisk = 0;
  let directCachedBytes = 0;

  try {
    if ('caches' in self) {
      const cache = await self.caches.open(MODEL_CACHE_NAME);
      for (const asset of REQUIRED_DIRECT_ASSETS) {
        const hit = await matchInModelCache(cache, asset.path);
        if (hit) {
          directCachedBytes += Number(hit.headers.get('content-length') || asset.approxBytes);
        }
      }
    }
  } catch {
    // Ignore cache inspection error
  }

  try {
    if (self.navigator?.storage?.getDirectory) {
      const root = await self.navigator.storage.getDirectory();
      const llmDir = await root.getDirectoryHandle(LLM_OPFS_DIR, { create: false });
      try {
        const cpFh = await llmDir.getFileHandle(GEMMA_RESUME_STATE_FILE, { create: false });
        const cpFile = await cpFh.getFile();
        const cp = JSON.parse(await cpFile.text()) as Partial<GemmaResumeCheckpoint>;
        if (typeof cp.shardCount === 'number' && cp.shardCount > 0) totalShards = cp.shardCount;
        if (typeof cp.totalDataBytes === 'number' && cp.totalDataBytes > 0) {
          totalDataBytes = cp.totalDataBytes;
        }
      } catch {
        // No checkpoint JSON yet
      }

      try {
        const partialDir = await llmDir.getDirectoryHandle(GEMMA_PARTIAL_DIR, { create: false });
        for (let idx = 0; idx < totalShards; idx += 1) {
          const fname = `part-${String(idx).padStart(2, '0')}.bin`;
          try {
            const sfh = await partialDir.getFileHandle(fname, { create: false });
            const sf = await sfh.getFile();
            if (sf.size > 0) {
              completedShards += 1;
              shardBytesOnDisk += sf.size;
            }
          } catch {
            // Shard not saved yet
          }
        }
      } catch {
        // No partial directory yet
      }
    }
  } catch {
    // No OPFS directory yet
  }

  return buildGemmaResumeState({
    completedShards,
    totalShards,
    downloadedBytes: directCachedBytes + shardBytesOnDisk,
    totalDataBytes,
    directAssetsBytes: DIRECT_APPROX_BYTES,
    isFullyCached: false,
  });
}

async function writeResumeCheckpoint(
  llmDir: FileSystemDirectoryHandle,
  cp: GemmaResumeCheckpoint
): Promise<void> {
  try {
    const fh = await llmDir.getFileHandle(GEMMA_RESUME_STATE_FILE, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(cp));
    await writable.close();
  } catch {
    // Non-fatal checkpoint error
  }
}

async function streamSingleAssetToCache(
  cache: Cache,
  assetPath: string,
  approxBytes: number,
  signal: AbortSignal,
  onProgress: (delta: number) => void
): Promise<number> {
  if (signal.aborted) {
    throw new DOMException('Download paused by user', 'AbortError');
  }
  const existing = await matchInModelCache(cache, assetPath);
  if (existing) {
    const size = Number(existing.headers.get('content-length') || approxBytes);
    onProgress(size);
    return size;
  }

  const fullUrl = `${self.location.origin}${assetPath}`;
  const res = await nativeFetch(fullUrl, {
    credentials: 'same-origin',
    cache: 'no-cache',
    signal,
  });
  if (!res.ok || res.redirected || res.headers.get('x-goog-iap-generated-response')) {
    throw new Error(`Failed to download ${assetPath} (HTTP ${res.status})`);
  }

  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress(buf.byteLength);
    await cache.put(
      fullUrl,
      new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
          'Content-Length': String(buf.byteLength),
        },
      })
    );
    return buf.byteLength;
  }

  const reader = res.body.getReader();
  const parts: BlobPart[] = [];
  let fileBytes = 0;
  while (true) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('Download paused by user', 'AbortError');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      parts.push(new Uint8Array(value));
      fileBytes += value.byteLength;
      onProgress(value.byteLength);
    }
  }

  const mime = assetPath.endsWith('.wasm')
    ? 'application/wasm'
    : assetPath.endsWith('.mjs')
      ? 'text/javascript'
      : assetPath.endsWith('.json')
        ? 'application/json'
        : 'application/octet-stream';

  const blob = new Blob(parts, { type: mime });
  await cache.put(
    fullUrl,
    new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(fileBytes),
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    })
  );
  return fileBytes;
}

async function streamGemmaBundleIntoStorage(signal: AbortSignal): Promise<void> {
  const cache = await self.caches.open(MODEL_CACHE_NAME);
  let downloadedBytes = 0;

  // Step A: Direct metadata, tokenizer, MiniLM embedder & WASM runtimes -> CacheStorage
  for (const asset of REQUIRED_DIRECT_ASSETS) {
    const shortName = asset.path.split('/').pop() || asset.path;
    await streamSingleAssetToCache(cache, asset.path, asset.approxBytes, signal, (delta) => {
      downloadedBytes += delta;
      const pct = Math.min(90, Math.round((downloadedBytes / TOTAL_BUNDLE_APPROX_BYTES) * 90));
      post({
        type: 'ENGINE_STATE',
        state: {
          status: 'downloading',
          downloadedBytes,
          totalBytes: Math.max(TOTAL_BUNDLE_APPROX_BYTES, downloadedBytes),
          progressPct: pct,
          statusText: `Downloading ${shortName} (${(downloadedBytes / 1e6).toFixed(0)} / ${(TOTAL_BUNDLE_APPROX_BYTES / 1e6).toFixed(0)} MB)...`,
        },
      });
    });
  }

  // Step B: Crash-Proof Per-Shard Resumable Download into OPFS partial/ -> Atomic Assembly
  const root = await self.navigator.storage.getDirectory();
  const llmDir = await root.getDirectoryHandle(LLM_OPFS_DIR, { create: true });
  for (const legacyFile of LEGACY_OPFS_FILENAMES) {
    try {
      await llmDir.removeEntry(legacyFile);
    } catch {
      // Legacy file not present
    }
  }

  const existingOpfs = await getOpfsGemmaFile();
  if (existingOpfs) {
    downloadedBytes += existingOpfs.size;
    post({
      type: 'ENGINE_STATE',
      state: {
        status: 'downloading',
        downloadedBytes,
        totalBytes: downloadedBytes,
        progressPct: 91,
        resumeState: buildGemmaResumeState({
          completedShards: DEFAULT_GEMMA_SHARD_COUNT,
          totalShards: DEFAULT_GEMMA_SHARD_COUNT,
          downloadedBytes,
          totalDataBytes: existingOpfs.size,
          directAssetsBytes: DIRECT_APPROX_BYTES,
          isFullyCached: true,
        }),
        statusText: 'Verified cached Google Gemma 3 1B-IT weights in local OPFS storage...',
      },
    });
    return;
  }

  if (signal.aborted) {
    throw new DOMException('Download paused by user', 'AbortError');
  }

  const mfRes = await nativeFetch(`${self.location.origin}/api/gemma-shards/manifest`, {
    credentials: 'same-origin',
    cache: 'no-cache',
    signal,
  });
  if (!mfRes.ok || mfRes.redirected) {
    throw new Error(`Could not fetch Gemma 3 shard manifest (HTTP ${mfRes.status})`);
  }
  const mf = (await mfRes.json()) as ShardManifest;
  const grandTotal = DIRECT_APPROX_BYTES + mf.totalDataBytes;
  const partialDir = await llmDir.getDirectoryHandle(GEMMA_PARTIAL_DIR, { create: true });

  // Scan OPFS partial/ to skip any already-verified shards with ZERO redundant network bytes!
  const verifiedSizes = new Map<number, number>();
  for (const shard of mf.shards) {
    try {
      const sfh = await partialDir.getFileHandle(shard.fileName, { create: false });
      const sf = await sfh.getFile();
      if (sf.size === shard.byteLength) {
        verifiedSizes.set(shard.index, sf.size);
      }
    } catch {
      // Not downloaded yet
    }
  }

  const plan = computeResumableShardPlan(mf.shards, verifiedSizes);
  const completedSet = new Set<number>(plan.completedIndices);
  downloadedBytes += plan.downloadedBytes;

  if (completedSet.size > 0) {
    const pct = Math.min(89, Math.round((downloadedBytes / grandTotal) * 89));
    post({
      type: 'ENGINE_STATE',
      state: {
        status: 'downloading',
        downloadedBytes,
        totalBytes: grandTotal,
        progressPct: pct,
        resumeState: buildGemmaResumeState({
          completedShards: completedSet.size,
          totalShards: mf.shards.length,
          downloadedBytes,
          totalDataBytes: mf.totalDataBytes,
          directAssetsBytes: DIRECT_APPROX_BYTES,
        }),
        statusText: `Resuming Google Gemma 3 1B-IT from shard ${completedSet.size + 1}/${mf.shards.length} (${completedSet.size} shards already saved)...`,
      },
    });
  }

  const BATCH_SIZE = 4;
  for (let batchStart = 0; batchStart < plan.missingShards.length; batchStart += BATCH_SIZE) {
    if (signal.aborted) {
      throw new DOMException('Download paused by user', 'AbortError');
    }
    const batch = plan.missingShards.slice(batchStart, batchStart + BATCH_SIZE);
    await Promise.all(
      batch.map(async (shard) => {
        const sRes = await nativeFetch(`${self.location.origin}${shard.url}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal,
        });
        if (
          !sRes.ok ||
          sRes.redirected ||
          sRes.headers.get('x-goog-iap-generated-response')
        ) {
          throw new Error(
            `Shard ${shard.index + 1}/${mf.shards.length} download failed (HTTP ${sRes.status})`
          );
        }
        const buf = await sRes.arrayBuffer();
        if (buf.byteLength !== shard.byteLength) {
          throw new Error(
            `Incomplete Gemma shard ${shard.index}: got ${buf.byteLength}, expected ${shard.byteLength}`
          );
        }

        // Write verified shard atomically into OPFS partial/ (NEVER wiped on pause/error!)
        const tmpShardName = `${shard.fileName}.tmp`;
        const tmpFh = await partialDir.getFileHandle(tmpShardName, { create: true });
        const sw = await tmpFh.createWritable();
        try {
          await sw.write(new Uint8Array(buf));
          await sw.close();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if (typeof (tmpFh as any).move === 'function') {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await (tmpFh as any).move(shard.fileName);
          } else {
            const finalSf = await partialDir.getFileHandle(shard.fileName, { create: true });
            const fsw = await finalSf.createWritable();
            await fsw.write(new Uint8Array(buf));
            await fsw.close();
            await partialDir.removeEntry(tmpShardName);
          }
        } catch (writeErr) {
          await sw.abort().catch(() => {});
          await partialDir.removeEntry(tmpShardName).catch(() => {});
          throw writeErr;
        }

        completedSet.add(shard.index);
        downloadedBytes += buf.byteLength;
        const pct = Math.min(89, Math.round((downloadedBytes / grandTotal) * 89));
        post({
          type: 'ENGINE_STATE',
          state: {
            status: 'downloading',
            downloadedBytes,
            totalBytes: grandTotal,
            progressPct: pct,
            resumeState: buildGemmaResumeState({
              completedShards: completedSet.size,
              totalShards: mf.shards.length,
              downloadedBytes,
              totalDataBytes: mf.totalDataBytes,
              directAssetsBytes: DIRECT_APPROX_BYTES,
            }),
            statusText: `Downloading Google Gemma 3 1B-IT shard ${completedSet.size}/${mf.shards.length} (${(downloadedBytes / 1e6).toFixed(0)} / ${(grandTotal / 1e6).toFixed(0)} MB)...`,
          },
        });
      })
    );

    // Persist checkpoint after each completed batch so page close/crash resumes cleanly!
    await writeResumeCheckpoint(llmDir, {
      modelId: GEMMA_MODEL_ID,
      totalDataBytes: mf.totalDataBytes,
      shardCount: mf.shards.length,
      completedIndices: Array.from(completedSet).sort((a, b) => a - b),
      downloadedBytes: Math.max(0, downloadedBytes - DIRECT_APPROX_BYTES),
      updatedAt: new Date().toISOString(),
    });
  }

  // All 54/54 shards verified in partial/ -> assemble sequentially into final OPFS model file!
  post({
    type: 'ENGINE_STATE',
    state: {
      status: 'downloading',
      downloadedBytes: grandTotal,
      totalBytes: grandTotal,
      progressPct: 90,
      statusText: `Assembling ${mf.shards.length}/${mf.shards.length} verified Gemma 3 shards into OPFS...`,
    },
  });

  const tempName = `${LLM_OPFS_FILENAME}.part`;
  const fileHandle = await llmDir.getFileHandle(tempName, { create: true });
  const writable = await fileHandle.createWritable();
  let assembledBytes = 0;

  try {
    for (const shard of mf.shards) {
      const sfh = await partialDir.getFileHandle(shard.fileName, { create: false });
      const sf = await sfh.getFile();
      const buf = await sf.arrayBuffer();
      if (buf.byteLength !== shard.byteLength) {
        throw new Error(`Partial shard ${shard.fileName} size mismatch during assembly`);
      }
      await writable.write(new Uint8Array(buf));
      assembledBytes += buf.byteLength;
    }

    if (assembledBytes !== mf.totalDataBytes) {
      throw new Error(`Assembled Gemma size mismatch: ${assembledBytes} !== ${mf.totalDataBytes}`);
    }

    await writable.close();

    // Commit final OPFS file atomically via move() or stream copy
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof (fileHandle as any).move === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (fileHandle as any).move(LLM_OPFS_FILENAME);
    } else {
      const finalHandle = await llmDir.getFileHandle(LLM_OPFS_FILENAME, { create: true });
      const finalWritable = await finalHandle.createWritable();
      const tmpFile = await fileHandle.getFile();
      await tmpFile.stream().pipeTo(finalWritable);
      await llmDir.removeEntry(tempName);
    }

    // ONLY AFTER atomic final commit succeeds, clean up partial/ and resume-state.json!
    await llmDir.removeEntry(GEMMA_PARTIAL_DIR, { recursive: true }).catch(() => {});
    await llmDir.removeEntry(GEMMA_RESUME_STATE_FILE).catch(() => {});
  } catch (err) {
    await writable.abort().catch(() => {});
    await llmDir.removeEntry(tempName).catch(() => {});
    throw err;
  }
}

async function embedText(text: string): Promise<Float32Array> {
  const output = await neuralExtractor(text, {
    pooling: 'mean',
    normalize: true,
  });
  return Float32Array.from(output.data as ArrayLike<number>);
}

async function activateGemmaPipeline(requestIdForRecovery?: string): Promise<void> {
  if (gemmaGenerator && neuralExtractor && retriever.hasNeuralEmbeddings() && !webgpuDeviceLost) {
    post({
      type: 'ENGINE_STATE',
      state: {
        tier: 'gemma-3-local',
        status: 'neural-ready',
        computeBackend: activeBackend,
        progressPct: 100,
        cachedInBrowser: true,
        embeddingDim: 384,
        statusText: 'Offline assistant is ready on this device',
        error: null,
      },
    });
    return;
  }

  if (activatingPromise) {
    return activatingPromise;
  }

  activatingPromise = (async () => {
    const downloadCtrl = new AbortController();
    activeDownloadAbortCtrl = downloadCtrl;
    try {
      await streamGemmaBundleIntoStorage(downloadCtrl.signal);

      post({
        type: 'ENGINE_STATE',
        state: {
          status: 'initializing',
          progressPct: 92,
          statusText: 'Preparing offline policy search...',
          error: null,
        },
      });

      if (!neuralExtractor) {
        neuralExtractor = await pipeline('feature-extraction', EMBEDDER_MODEL_ID, {
          dtype: 'q8',
          device: 'wasm',
        });
      }

      if (!retriever.hasNeuralEmbeddings()) {
        const inputs = retriever.getEmbeddingInputs();
        for (let i = 0; i < inputs.length; i++) {
          const vec = await embedText(inputs[i].text);
          retriever.setSectionEmbedding(inputs[i].id, vec);
        }
      }

      const preferred = await detectPreferredDevice();
      post({
        type: 'ENGINE_STATE',
        state: {
          status: 'initializing',
          progressPct: 96,
          statusText: 'Starting offline assistant on this device...',
          error: null,
        },
      });

      if (preferred === 'webgpu') {
        try {
          gemmaGenerator = await pipeline('text-generation', GEMMA_MODEL_ID, {
            dtype: 'q4',
            device: 'webgpu',
          });
          activeBackend = 'webgpu';
          attachGpuDeviceLostWatcher();
        } catch (webgpuInitErr) {
          // transformers.js v4 webInitChain becomes permanently rejected after a WebGPU create failure.
          // Quarantine WebGPU in OPFS and ask the host to terminate & respawn a clean WASM SIMD worker.
          const reason = extractErrorMessage(webgpuInitErr);
          webgpuDeviceLost = true;
          forceWasmBackend = true;
          await disposeGemmaGeneratorSafely();
          await writeWebGpuQuarantineToOpfs(reason);
          post({
            type: 'BACKEND_RECOVERY_REQUIRED',
            requestId: requestIdForRecovery,
            reason,
            fallbackBackend: 'wasm',
          });
          return;
        }
      } else {
        gemmaGenerator = await pipeline('text-generation', GEMMA_MODEL_ID, {
          dtype: 'q4',
          device: 'wasm',
        });
        activeBackend = 'wasm';
      }

      post({
        type: 'ENGINE_STATE',
        state: {
          tier: 'gemma-3-local',
          status: 'neural-ready',
          computeBackend: activeBackend,
          progressPct: 100,
          downloadedBytes: TOTAL_BUNDLE_APPROX_BYTES,
          totalBytes: TOTAL_BUNDLE_APPROX_BYTES,
          cachedInBrowser: true,
          resumeState: buildGemmaResumeState({
            completedShards: DEFAULT_GEMMA_SHARD_COUNT,
            totalShards: DEFAULT_GEMMA_SHARD_COUNT,
            downloadedBytes: TOTAL_BUNDLE_APPROX_BYTES,
            totalDataBytes: APPROX_GEMMA_DATA_BYTES,
            directAssetsBytes: DIRECT_APPROX_BYTES,
            isFullyCached: true,
          }),
          embeddingDim: 384,
          indexedChunks: retriever.getSections().length,
          statusText: 'Offline assistant is ready on this device',
          error: null,
        },
      });
    } catch (err) {
      const isPaused =
        downloadCtrl.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');
      const msg = err instanceof Error ? err.message : String(err);
      gemmaGenerator = null;
      const resumeState = await inspectOpfsPartialResumeState(false);
      const pct =
        resumeState.totalBytes > 0
          ? Math.min(89, Math.round((resumeState.downloadedBytes / resumeState.totalBytes) * 89))
          : 0;
      post({
        type: 'ENGINE_STATE',
        state: {
          tier: 'not-downloaded',
          status: isPaused ? 'paused' : 'error',
          progressPct: pct,
          downloadedBytes: resumeState.downloadedBytes,
          totalBytes: resumeState.totalBytes,
          resumeState,
          statusText: isPaused
            ? `Download paused (${resumeState.completedShards}/${resumeState.totalShards} parts saved)`
            : 'Download interrupted — saved progress is kept so you can resume',
          error: isPaused ? null : `Could not start the offline assistant: ${msg}`,
        },
      });
      if (!isPaused) {
        throw err;
      }
    } finally {
      if (activeDownloadAbortCtrl === downloadCtrl) {
        activeDownloadAbortCtrl = null;
      }
      activatingPromise = null;
    }
  })();

  return activatingPromise;
}

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'INIT_ENGINE') {
    if (msg.forceBackend === 'wasm') {
      forceWasmBackend = true;
    }
    if (msg.categories && msg.categories.length > 0) {
      dynamicCategories = msg.categories;
    }
    if (msg.branding) {
      dynamicBranding = msg.branding;
    }
    if (msg.guardrailMode) {
      dynamicGuardrailMode = msg.guardrailMode;
    }
    if (msg.allowedDomainTags) {
      dynamicAllowedDomainTags = msg.allowedDomainTags;
    }
    if (msg.customSections && msg.customSections.length > 0) {
      retriever.updateSections(msg.customSections);
    }
    const cached = await isGemmaBundleFullyCached();
    const resumeState = await inspectOpfsPartialResumeState(cached);
    const partialPct =
      !cached && resumeState.hasPartialDownload && resumeState.totalBytes > 0
        ? Math.min(89, Math.round((resumeState.downloadedBytes / resumeState.totalBytes) * 89))
        : 0;
    post({
      type: 'ENGINE_STATE',
      state: {
        tier: 'not-downloaded',
        status: cached
          ? 'initializing'
          : resumeState.hasPartialDownload
            ? 'paused'
            : 'not-downloaded',
        indexedChunks: retriever.getSections().length,
        cachedInBrowser: cached,
        downloadedBytes: resumeState.downloadedBytes,
        totalBytes: resumeState.totalBytes,
        progressPct: cached ? 92 : partialPct,
        resumeState,
        statusText: cached
          ? 'Saved offline assistant found — starting up...'
          : resumeState.hasPartialDownload
            ? `Ready to resume (${resumeState.completedShards}/${resumeState.totalShards} parts saved)`
            : 'Download once to get answers without internet',
        error: null,
      },
    });

    if (msg.checkCachedModel && cached) {
      try {
        await activateGemmaPipeline();
      } catch {
        // State already posted
      }
    }
    return;
  }

  if (msg.type === 'PAUSE_MODEL_DOWNLOAD') {
    activeDownloadAbortCtrl?.abort(new DOMException('Download paused by user', 'AbortError'));
    return;
  }

  if (msg.type === 'UPDATE_CORPUS') {
    if (typeof msg.offTopicTokenCap === 'number' && msg.offTopicTokenCap >= 30) {
      dynamicOffTopicTokenCap = Math.min(100, Math.floor(msg.offTopicTokenCap));
    }
    if (typeof msg.customPersonaNote === 'string') {
      dynamicPersonaNote = msg.customPersonaNote.trim().slice(0, 280);
    }
    if (msg.categories && msg.categories.length > 0) {
      dynamicCategories = msg.categories;
    }
    if (msg.branding) {
      dynamicBranding = msg.branding;
    }
    if (msg.guardrailMode) {
      dynamicGuardrailMode = msg.guardrailMode;
    }
    if (msg.allowedDomainTags) {
      dynamicAllowedDomainTags = msg.allowedDomainTags;
    }
    retriever.updateSections(msg.sections);
    if (neuralExtractor) {
      const inputs = retriever.getEmbeddingInputs();
      for (const item of inputs) {
        if (!retriever.hasEmbeddingFor(item.id)) {
          try {
            const vec = await embedText(item.text);
            retriever.setSectionEmbedding(item.id, vec);
          } catch {
            // Lexical BM25F remains active
          }
        }
      }
    }
    post({
      type: 'ENGINE_STATE',
      state: {
        indexedChunks: retriever.getSections().length,
      },
    });
    return;
  }

  if (msg.type === 'ACTIVATE_NEURAL_MODEL') {
    if (msg.forceBackend === 'wasm') {
      forceWasmBackend = true;
    }
    try {
      await activateGemmaPipeline();
    } catch {
      // State already posted
    }
    return;
  }

  if (msg.type === 'ASK_ASSISTANT') {
    const t0 = performance.now();
    try {
      if (activeBackend === 'webgpu' && webgpuDeviceLost) {
        const reason = 'WebGPU device was lost prior to inference';
        await disposeGemmaGeneratorSafely();
        await writeWebGpuQuarantineToOpfs(reason);
        post({
          type: 'BACKEND_RECOVERY_REQUIRED',
          requestId: msg.requestId,
          reason,
          fallbackBackend: 'wasm',
        });
        return;
      }

      if (!gemmaGenerator) {
        const cached = await isGemmaBundleFullyCached();
        if (!cached && (msg.offlineMode || msg.failoverFromCloud)) {
          post({
            type: 'ASSISTANT_ERROR',
            requestId: msg.requestId,
            errorKind: 'setup',
            message: msg.failoverFromCloud
              ? `Could not reach the online AI service, and the **offline assistant** has not been downloaded to this device yet. When connected, tap **"Save for Offline"** so ${dynamicBranding.appName} works anytime without internet.`
              : 'The **offline assistant** has not been downloaded to this device yet. Connect briefly to the internet and tap **"Save for Offline"** (or open **Settings → Offline Storage**) so answers work without signal.',
          });
          return;
        }
        await activateGemmaPipeline(msg.requestId);
        if (!gemmaGenerator) {
          // Recovery respawn was triggered inside activateGemmaPipeline; host will replay this query on WASM
          return;
        }
      }

      const scope = currentScopeContext();
      const expandedQuery = expandContextualQuery(msg.query, msg.chatHistory, scope);

      let queryVec: Float32Array | null = null;
      if (neuralExtractor && retriever.hasNeuralEmbeddings()) {
        try {
          queryVec = await embedText(expandedQuery);
        } catch {
          queryVec = null;
        }
      }

      const ranked = retriever.search(expandedQuery, msg.categoryFilter, queryVec, 3);
      const ragMeta = extractRagMetadata({
        query: msg.query,
        expandedQuery,
        ranked,
        settings: msg.settings,
        chatHistory: msg.chatHistory,
        scope,
      });

      const mergedSettings = dynamicPersonaNote
        ? {
            ...msg.settings,
            customContextNote: msg.settings.customContextNote
              ? `${msg.settings.customContextNote}. ${dynamicPersonaNote}`
              : dynamicPersonaNote,
          }
        : msg.settings;

      const gemmaMessages = buildGemmaChatMessages({
        query: msg.query,
        chatHistory: msg.chatHistory,
        settings: mergedSettings,
        isPolicyRelevant: ragMeta.isPolicyRelevant,
        ragContextBlock: ragMeta.ragContextBlock,
        opfsShardsMounted: msg.opfsShardsMounted,
        intentTier: ragMeta.intentTier,
        scope,
      });

      const maxNewTokens =
        ragMeta.intentTier === 'out-of-scope'
          ? dynamicOffTopicTokenCap
          : getTokenBudgetForIntent(
              ragMeta.intentTier,
              msg.settings.responseLength,
              'local'
            );

      const effectiveTemp =
        ragMeta.intentTier === 'out-of-scope'
          ? Math.max(0.2, msg.settings.temperature)
          : msg.settings.temperature;
      const useSampling = effectiveTemp >= 0.15;

      let streamedText = '';
      let streamCallbacks = 0;
      let firstTokenAt: number | null = null;

      const streamer = new TextStreamer(gemmaGenerator.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (tokenChunk: string) => {
          if (!tokenChunk) return;
          if (firstTokenAt === null) {
            firstTokenAt = performance.now();
          }
          streamCallbacks++;
          streamedText += tokenChunk;
          post({
            type: 'ASSISTANT_TOKEN',
            requestId: msg.requestId,
            delta: tokenChunk,
            content: streamedText,
          });
        },
      });

      const genStart = performance.now();
      const output = await gemmaGenerator(gemmaMessages, {
        max_new_tokens: maxNewTokens,
        do_sample: useSampling,
        ...(useSampling ? { temperature: effectiveTemp, top_p: 0.9 } : {}),
        repetition_penalty: 1.05,
        streamer,
      });

      const decodeStart = firstTokenAt ?? genStart;
      const decodeElapsedSec = Math.max(0.08, (performance.now() - decodeStart) / 1000);
      const totalLatencyMs = Math.max(1, Math.round(performance.now() - t0));

      let rawFinalContent = streamedText.trim();
      if (!rawFinalContent && Array.isArray(output) && output[0]?.generated_text) {
        const gt = output[0].generated_text;
        const lastTurn = Array.isArray(gt) ? gt[gt.length - 1] : null;
        if (lastTurn && typeof lastTurn.content === 'string') {
          rawFinalContent = lastTurn.content.trim();
        }
      }

      const finalContent = enforceGuardrailCompleteness(
        rawFinalContent,
        ragMeta.intentTier,
        ragMeta.detectedLanguage,
        scope
      );

      const rawApproxTokens = Math.max(
        streamCallbacks,
        Math.round(finalContent.split(/\s+/).filter(Boolean).length * 1.25)
      );
      const approxTokens =
        ragMeta.intentTier === 'out-of-scope'
          ? Math.min(75, rawApproxTokens)
          : rawApproxTokens;
      const tokPerSec = Number((approxTokens / decodeElapsedSec).toFixed(1));

      post({
        type: 'ASSISTANT_ANSWER',
        requestId: msg.requestId,
        answerMarkdown: finalContent,
        citations: ragMeta.citations,
        followUpPrompts: ragMeta.followUpPrompts,
        telemetry: {
          engineTier: 'gemma-3-local',
          modelLabel: `Google Gemma 3 1B-IT (${activeBackend === 'webgpu' ? 'WebGPU' : 'WASM'})`,
          computeBackend: activeBackend,
          latencyMs: totalLatencyMs,
          tokensGenerated: approxTokens,
          tokensPerSec: tokPerSec,
          networkBytesUsed: 0,
          offlineVerified: msg.offlineMode,
          opfsShardsMounted: msg.opfsShardsMounted,
          opfsFastPackMounted: msg.opfsFastPackMounted,
          topScore: ragMeta.topScore,
          detectedLanguage: ragMeta.detectedLanguage,
          intentTier: ragMeta.intentTier,
          failoverFromCloud: Boolean(msg.failoverFromCloud),
        },
      });
    } catch (err) {
      const rawMsg = extractErrorMessage(err);
      if (isWebGpuRuntimeFailure(err, activeBackend)) {
        // transformers.js v4 webInferenceChain is permanently rejected after an OrtRun() GPU failure.
        // Quarantine WebGPU in OPFS, release dead GPU handles, and trigger clean WASM worker respawn + replay.
        webgpuDeviceLost = true;
        forceWasmBackend = true;
        await disposeGemmaGeneratorSafely();
        await writeWebGpuQuarantineToOpfs(rawMsg);
        post({
          type: 'BACKEND_RECOVERY_REQUIRED',
          requestId: msg.requestId,
          reason: rawMsg,
          fallbackBackend: 'wasm',
        });
        return;
      }

      const formatted = formatWorkerErrorForUser(rawMsg, 'runtime');
      post({
        type: 'ASSISTANT_ERROR',
        requestId: msg.requestId,
        errorKind: 'runtime',
        message: formatted.body,
      });
    }
  }
});
