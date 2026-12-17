import type { ComputeBackend } from '../types';

export const MIN_WEBGPU_MAX_BUFFER_BYTES = 1_073_741_824; // 1 GiB (859 MB Gemma 3 q4 + 262k logits staging)
export const MIN_WEBGPU_MAX_STORAGE_BINDING_BYTES = 268_435_456; // 256 MiB
export const WEBGPU_QUARANTINE_STORAGE_KEY = 'offgridpwa_webgpu_quarantine_v1';
export const WEBGPU_QUARANTINE_OPFS_FILE = 'backend-pref.json';
export const WEBGPU_QUARANTINE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface WebGpuQuarantineRecord {
  forceWasm: boolean;
  reason: string;
  userAgent: string;
  recordedAt: string;
}

export interface WebGpuAdapterLike {
  isFallbackAdapter?: boolean;
  limits?: {
    maxBufferSize?: number;
    maxStorageBufferBindingSize?: number;
  };
}

const EXPLICIT_WEBGPU_ERROR_RE =
  /(\[?device\]?\s+is\s+lost|gpu\s*device\s*lost|mapasyncstatus|mapasync|gpubuffer|buffer_manager\.cc|providers\/webgpu|wgpu::|webgpu|failed to download data from buffer|gpuoutofmemoryerror|gpuinternalerror|gpuvalidationerror)/i;

const ORT_EXECUTION_ERROR_RE =
  /(failed to call ortrun|ortrun\(|error_code:\s*\d+|inferencesession|createinferencesession)/i;

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function isAbortLikeError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true;
  const msg = extractErrorMessage(err);
  return /download paused by user|aborterror/i.test(msg);
}

/**
 * Determines whether a worker/ONNX Runtime failure stems from WebGPU device loss,
 * Dawn buffer mapping errors, or GPU execution failures that require terminating
 * the poisoned worker (due to transformers.js rejected inference/init chains) and
 * seamlessly respawning on multi-threaded WASM SIMD.
 */
export function isWebGpuRuntimeFailure(
  err: unknown,
  activeBackend?: ComputeBackend
): boolean {
  if (isAbortLikeError(err)) return false;
  const msg = extractErrorMessage(err);
  if (EXPLICIT_WEBGPU_ERROR_RE.test(msg)) {
    return true;
  }
  if (activeBackend === 'webgpu' && ORT_EXECUTION_ERROR_RE.test(msg)) {
    return true;
  }
  return false;
}

/**
 * Guards against software fallback adapters (SwiftShader/WARP) and low-limit GPUs
 * that are prone to `[Device] is lost` or `mapAsync` OOM on Gemma 3 1B-IT (q4).
 */
export function isWebGpuAdapterSuitable(
  adapter: WebGpuAdapterLike | null | undefined
): boolean {
  if (!adapter) return false;
  if (adapter.isFallbackAdapter === true) return false;
  const maxBuf = adapter.limits?.maxBufferSize;
  const maxStorage = adapter.limits?.maxStorageBufferBindingSize;
  if (typeof maxBuf === 'number' && maxBuf < MIN_WEBGPU_MAX_BUFFER_BYTES) {
    return false;
  }
  if (
    typeof maxStorage === 'number' &&
    maxStorage < MIN_WEBGPU_MAX_STORAGE_BINDING_BYTES
  ) {
    return false;
  }
  return true;
}

export function isQuarantineActive(
  record: Partial<WebGpuQuarantineRecord> | null | undefined,
  currentUserAgent: string,
  nowMs = Date.now()
): boolean {
  if (!record || record.forceWasm !== true) return false;
  if (record.userAgent && currentUserAgent && record.userAgent !== currentUserAgent) {
    return false;
  }
  if (!record.recordedAt) return true;
  const ts = Date.parse(record.recordedAt);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts < WEBGPU_QUARANTINE_TTL_MS;
}

export function createQuarantineRecord(
  reason: string,
  userAgent: string,
  nowIso = new Date().toISOString()
): WebGpuQuarantineRecord {
  return {
    forceWasm: true,
    reason: reason.slice(0, 240),
    userAgent,
    recordedAt: nowIso,
  };
}

export function loadLocalWebGpuQuarantine(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const raw = window.localStorage.getItem(WEBGPU_QUARANTINE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<WebGpuQuarantineRecord>;
    return isQuarantineActive(parsed, window.navigator?.userAgent || '');
  } catch {
    return false;
  }
}

export function saveLocalWebGpuQuarantine(reason: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const rec = createQuarantineRecord(reason, window.navigator?.userAgent || '');
    window.localStorage.setItem(WEBGPU_QUARANTINE_STORAGE_KEY, JSON.stringify(rec));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Strips raw internal C++/ONNX Runtime file paths before rendering any fallback
 * notice in the chat UI so users always see calm, actionable copy.
 */
export function formatWorkerErrorForUser(
  rawMessage: string,
  errorKind: 'setup' | 'runtime' = 'runtime'
): { heading: string; body: string } {
  const clean = (rawMessage || '').trim();
  if (errorKind === 'setup') {
    return {
      heading: 'Offline Setup Needed',
      body:
        clean ||
        'The offline assistant has not been downloaded to this device yet. Connect briefly to the internet and tap **"Set Up Offline"** to save it.',
    };
  }

  if (EXPLICIT_WEBGPU_ERROR_RE.test(clean)) {
    return {
      heading: 'Offline Assistant Notice',
      body:
        'Your device reset while answering offline. The offline assistant has automatically switched to a more reliable offline mode — please send your question once more.',
    };
  }

  // Never leak raw C++ build machine paths (/mnt/azure_nvme_temp/...) to users
  if (/\/mnt\/|onnxruntime\/core\/|ERROR_CODE:\s*\d+/i.test(clean)) {
    return {
      heading: 'Offline Assistant Notice',
      body:
        'The offline assistant ran into a temporary interruption. Please send your question again; if this continues, reload the app.',
    };
  }

  return {
    heading: 'Offline Assistant Notice',
    body: clean || 'The offline assistant could not finish that answer. Please try again.',
  };
}
