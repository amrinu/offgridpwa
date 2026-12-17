import { DEFAULT_TOPIC_CATEGORIES } from '../data/knowledgePack';
import type { KbManifest, OpfsShardSample, PwaUpdateManifest } from '../types';

const VAULT_DIR_NAME = 'offgridpwa-vault-v1';
const SHARDS_DIR_NAME = 'shards';
const FAST_PACK_FILENAME = 'fast-pack-v1.ogpack';
const KB_OVERLAY_FILENAME = 'kb-live-overlay.json';
const SHARD_REV_STORAGE_KEY = 'offgridpwa_shard_revs_v1';

export const DEFAULT_SHARD_COUNT = DEFAULT_TOPIC_CATEGORIES.length;
export const DEFAULT_FAST_PACK_BYTES = 32_000;
export const DEFAULT_SHARD_BYTES = 16_000;
export const DEFAULT_TOTAL_VAULT_BYTES = DEFAULT_SHARD_COUNT * DEFAULT_SHARD_BYTES;

export function loadLocalShardRevisions(): Record<number, number> {
  try {
    const raw = localStorage.getItem(SHARD_REV_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    const out: Record<number, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number') out[Number(k)] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLocalShardRevision(shardId: number, revision: number): Record<number, number> {
  const cur = loadLocalShardRevisions();
  cur[shardId] = revision;
  try {
    localStorage.setItem(SHARD_REV_STORAGE_KEY, JSON.stringify(cur));
  } catch {
    // Ignore
  }
  return cur;
}

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore permission quirks in headless/incognito contexts
  }
  return false;
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number }> {
  try {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      return {
        usage: est.usage ?? 0,
        quota: est.quota ?? 0,
      };
    }
  } catch {
    // Fallback
  }
  return { usage: 0, quota: 0 };
}

async function getVaultDirs(): Promise<{
  vaultDir: FileSystemDirectoryHandle;
  shardsDir: FileSystemDirectoryHandle;
}> {
  const root = await navigator.storage.getDirectory();
  const vaultDir = await root.getDirectoryHandle(VAULT_DIR_NAME, { create: true });
  const shardsDir = await vaultDir.getDirectoryHandle(SHARDS_DIR_NAME, { create: true });
  return { vaultDir, shardsDir };
}

export function shardFileName(shardId: number): string {
  return `shard-${String(shardId).padStart(2, '0')}.ogpack`;
}

export interface VaultInspectionSummary {
  fastPackPresent: boolean;
  fastPackBytes: number;
  syncedShards: number[];
  totalSyncedShardBytes: number;
}

export async function inspectVaultState(
  expectedShardCount: number = DEFAULT_SHARD_COUNT
): Promise<VaultInspectionSummary> {
  if (!isOpfsSupported()) {
    return {
      fastPackPresent: false,
      fastPackBytes: 0,
      syncedShards: [],
      totalSyncedShardBytes: 0,
    };
  }

  let vaultDir: FileSystemDirectoryHandle;
  let shardsDir: FileSystemDirectoryHandle;
  try {
    const dirs = await getVaultDirs();
    vaultDir = dirs.vaultDir;
    shardsDir = dirs.shardsDir;
  } catch {
    return {
      fastPackPresent: false,
      fastPackBytes: 0,
      syncedShards: [],
      totalSyncedShardBytes: 0,
    };
  }
  let fastPackPresent = false;
  let fastPackBytes = 0;

  try {
    const fh = await vaultDir.getFileHandle(FAST_PACK_FILENAME, { create: false });
    const file = await fh.getFile();
    if (file.size >= 128) {
      fastPackPresent = true;
      fastPackBytes = file.size;
    }
  } catch {
    fastPackPresent = false;
  }

  const syncedShards: number[] = [];
  let totalSyncedShardBytes = 0;

  for (let i = 0; i < expectedShardCount; i++) {
    try {
      const sh = await shardsDir.getFileHandle(shardFileName(i), { create: false });
      const file = await sh.getFile();
      if (file.size >= 128) {
        syncedShards.push(i);
        totalSyncedShardBytes += file.size;
      }
    } catch {
      // Shard not yet downloaded
    }
  }

  return {
    fastPackPresent,
    fastPackBytes,
    syncedShards,
    totalSyncedShardBytes,
  };
}

async function streamUrlToOpfsFile(
  url: string,
  dirHandle: FileSystemDirectoryHandle,
  fileName: string,
  signal: AbortSignal,
  onChunk: (deltaBytes: number, responseTotalBytes: number) => void
): Promise<number> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });

  if (
    !res.ok ||
    res.redirected ||
    res.headers.get('x-goog-iap-generated-response') ||
    res.headers.get('x-offgridpwa-pack-verified') !== '1'
  ) {
    throw new Error(`Sync stream rejected for ${url} (HTTP ${res.status})`);
  }

  if (!res.body) {
    throw new Error('ReadableStream body unavailable on response');
  }

  const expectedHeaderBytes = Number(res.headers.get('content-length') || 0);
  let existedBefore = false;
  try {
    const existingHandle = await dirHandle.getFileHandle(fileName, { create: false });
    const existingFile = await existingHandle.getFile();
    existedBefore = existingFile.size >= 128;
  } catch {
    existedBefore = false;
  }

  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  const reader = res.body.getReader();
  let written = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        written += value.byteLength;
        onChunk(value.byteLength, expectedHeaderBytes || written);
      }
    }
    if (written === 0 || (expectedHeaderBytes > 0 && written !== expectedHeaderBytes)) {
      throw new Error(`Incomplete shard stream (${written} of ${expectedHeaderBytes} bytes)`);
    }
    await writable.close();
    return written;
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // Ignore reader cancel cleanup error
    }
    try {
      await writable.abort();
    } catch {
      // Ignore abort cleanup error
    }
    // Preserve a previously valid cached shard on failed update; only delete newly created empty/partial files
    if (!existedBefore) {
      try {
        await dirHandle.removeEntry(fileName);
      } catch {
        // Ignore partial file cleanup error
      }
    }
    throw err;
  } finally {
    reader.releaseLock();
  }
}

export async function syncFastIndexPack(
  signal: AbortSignal,
  onProgress: (bytesWritten: number, totalBytes: number, mbps: number) => void
): Promise<number> {
  const { vaultDir } = await getVaultDirs();
  const startTime = performance.now();
  let bytesSoFar = 0;

  const total = await streamUrlToOpfsFile(
    '/api/kb/fast-pack',
    vaultDir,
    FAST_PACK_FILENAME,
    signal,
    (delta, respTotal) => {
      bytesSoFar += delta;
      const elapsedSec = Math.max(0.05, (performance.now() - startTime) / 1000);
      const mbps = bytesSoFar / 1e6 / elapsedSec;
      onProgress(bytesSoFar, Math.max(respTotal, bytesSoFar), Number(mbps.toFixed(1)));
    }
  );

  return total;
}

export async function syncFullVaultCorpus(
  signal: AbortSignal,
  onProgress: (info: {
    shardIndex: number;
    syncedShards: number[];
    totalSyncedShardBytes: number;
    progressBytes: number;
    targetBytes: number;
    mbps: number;
  }) => void,
  maxShardsToSync: number = DEFAULT_SHARD_COUNT,
  forceRefreshShardIds: number[] = [],
  manifestVault?: PwaUpdateManifest['vault'] | null
): Promise<number[]> {
  const { shardsDir } = await getVaultDirs();
  const currentState = await inspectVaultState(maxShardsToSync);
  const forceSet = new Set<number>(
    Array.isArray(forceRefreshShardIds) ? forceRefreshShardIds : []
  );
  const syncedSet = new Set<number>(
    currentState.syncedShards.filter((s) => s < maxShardsToSync && !forceSet.has(s))
  );

  const shardByteLookup = new Map<number, number>();
  if (manifestVault?.shards) {
    for (const s of manifestVault.shards) {
      shardByteLookup.set(s.shardId, s.byteLength);
    }
  }

  let targetTotalBytes = 0;
  for (let i = 0; i < maxShardsToSync; i += 1) {
    targetTotalBytes += shardByteLookup.get(i) ?? DEFAULT_SHARD_BYTES;
  }

  let cumulativeBytes = 0;
  for (const sid of syncedSet) {
    cumulativeBytes += shardByteLookup.get(sid) ?? DEFAULT_SHARD_BYTES;
  }
  let newlyStreamedBytes = 0;
  const startTime = performance.now();

  for (let shardId = 0; shardId < maxShardsToSync; shardId++) {
    if (signal.aborted) {
      throw new DOMException('Sync paused by user', 'AbortError');
    }
    if (syncedSet.has(shardId)) {
      onProgress({
        shardIndex: shardId,
        syncedShards: Array.from(syncedSet).sort((a, b) => a - b),
        totalSyncedShardBytes: cumulativeBytes,
        progressBytes: cumulativeBytes,
        targetBytes: Math.max(targetTotalBytes, cumulativeBytes),
        mbps: 0,
      });
      continue;
    }

    const written = await streamUrlToOpfsFile(
      `/api/kb/shards/${shardId}`,
      shardsDir,
      shardFileName(shardId),
      signal,
      (delta, respTotal) => {
        if (!shardByteLookup.has(shardId) && respTotal > 0) {
          targetTotalBytes += respTotal - DEFAULT_SHARD_BYTES;
          shardByteLookup.set(shardId, respTotal);
        }
        cumulativeBytes += delta;
        newlyStreamedBytes += delta;
        const elapsedSec = Math.max(0.05, (performance.now() - startTime) / 1000);
        const mbps = newlyStreamedBytes / 1e6 / elapsedSec;
        onProgress({
          shardIndex: shardId,
          syncedShards: Array.from(syncedSet).sort((a, b) => a - b),
          totalSyncedShardBytes: cumulativeBytes,
          progressBytes: cumulativeBytes,
          targetBytes: Math.max(targetTotalBytes, cumulativeBytes),
          mbps: Number(mbps.toFixed(1)),
        });
      }
    );

    if (written > 0) {
      shardByteLookup.set(shardId, written);
    }

    syncedSet.add(shardId);
    const localRevs = loadLocalShardRevisions();
    if (!localRevs[shardId]) {
      saveLocalShardRevision(shardId, 1);
    }
    onProgress({
      shardIndex: shardId,
      syncedShards: Array.from(syncedSet).sort((a, b) => a - b),
      totalSyncedShardBytes: cumulativeBytes,
      progressBytes: cumulativeBytes,
      targetBytes: Math.max(targetTotalBytes, cumulativeBytes),
      mbps: Number(
        (newlyStreamedBytes / 1e6 / Math.max(0.05, (performance.now() - startTime) / 1000)).toFixed(
          1
        )
      ),
    });
  }

  return Array.from(syncedSet).sort((a, b) => a - b);
}

export async function readOpfsSample(target: 'fast' | number): Promise<OpfsShardSample | null> {
  if (!isOpfsSupported()) return null;

  try {
    const { vaultDir, shardsDir } = await getVaultDirs();
    const fileName = target === 'fast' ? FAST_PACK_FILENAME : shardFileName(target);
    const dir = target === 'fast' ? vaultDir : shardsDir;
    const handle = await dir.getFileHandle(fileName, { create: false });
    const file = await handle.getFile();

    // Read only first 32 KB slice from disk — zero full-file RAM load
    const headText = await file.slice(0, 32768).text();
    const lines = headText.split('\n').filter((l) => l.trim().length > 0);
    const headerBanner = lines[0] ?? 'OffgridPWA OPFS Knowledge Pack';

    const sampleRecords: OpfsShardSample['sampleRecords'] = [];
    for (let i = 1; i < lines.length && sampleRecords.length < 8; i++) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (parsed && parsed.recordId) {
          sampleRecords.push({
            recordId: String(parsed.recordId),
            dateOrStatus: String(parsed.dateOrStatus || 'Active'),
            category: String(parsed.category || 'Policy'),
            sizeLabel: String(parsed.sizeLabel || 'Full Text'),
            documentHeading: String(parsed.documentHeading || parsed.title || ''),
            summaryNote: String(parsed.summaryNote || ''),
          });
        }
      } catch {
        // Ignore truncated last line of 32 KB slice
      }
    }

    return {
      fileName,
      byteSize: file.size,
      headerBanner,
      sampleRecords,
    };
  } catch {
    return null;
  }
}

export async function syncSingleTopicShard(
  shardId: number,
  targetRevision: number,
  signal: AbortSignal,
  onProgress?: (bytesWritten: number, totalBytes: number, mbps: number) => void
): Promise<number> {
  const { shardsDir } = await getVaultDirs();
  const startTime = performance.now();
  let written = 0;

  await streamUrlToOpfsFile(
    `/api/kb/shards/${shardId}`,
    shardsDir,
    shardFileName(shardId),
    signal,
    (delta, respTotal) => {
      written += delta;
      if (onProgress) {
        const elapsedSec = Math.max(0.05, (performance.now() - startTime) / 1000);
        const mbps = Number((written / 1e6 / elapsedSec).toFixed(1));
        onProgress(written, Math.max(respTotal, written), mbps);
      }
    }
  );

  saveLocalShardRevision(shardId, targetRevision);
  return written;
}

let kbOverlayWriteQueue: Promise<void> = Promise.resolve();

export async function writeKbOverlayToOpfs(payload: unknown): Promise<void> {
  if (!isOpfsSupported()) return;
  const serialized = JSON.stringify(payload);
  const task = kbOverlayWriteQueue.then(async () => {
    try {
      const { vaultDir } = await getVaultDirs();
      const fh = await vaultDir.getFileHandle(KB_OVERLAY_FILENAME, { create: true });
      const writable = await fh.createWritable();
      try {
        await writable.write(serialized);
        await writable.close();
      } catch {
        await writable.abort().catch(() => {});
      }
    } catch {
      // Non-fatal fallback to localStorage
    }
  });
  kbOverlayWriteQueue = task.catch(() => {});
  await task;
}

export async function purgeOpfsVault(): Promise<void> {
  try {
    localStorage.removeItem(SHARD_REV_STORAGE_KEY);
  } catch {
    // Ignore
  }
  if (!isOpfsSupported()) return;
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(VAULT_DIR_NAME, { recursive: true });
  } catch {
    // Already clean
  }
}

export async function fetchKbManifest(): Promise<KbManifest | null> {
  try {
    const res = await fetch('/api/kb/manifest', {
      credentials: 'same-origin',
    });
    if (!res.ok || res.redirected) return null;
    return (await res.json()) as KbManifest;
  } catch {
    return null;
  }
}
