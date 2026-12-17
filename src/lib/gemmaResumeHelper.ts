import type { GemmaResumeState } from '../types';

export const GEMMA_PARTIAL_DIR = 'partial';
export const GEMMA_RESUME_STATE_FILE = 'resume-state.json';
export const DEFAULT_GEMMA_SHARD_COUNT = 54;
export const DEFAULT_GEMMA_DATA_BYTES = 859_106_816;

export interface GemmaResumeCheckpoint {
  modelId: string;
  totalDataBytes: number;
  shardCount: number;
  completedIndices: number[];
  downloadedBytes: number;
  updatedAt: string;
}

export interface ShardPlanItem {
  index: number;
  fileName: string;
  url: string;
  byteLength: number;
}

/**
 * Pure planner that inspects verified already-downloaded partial shard sizes
 * and partitions them into zero-refetch skipped shards vs. remaining missing shards.
 */
export function computeResumableShardPlan(
  shards: ShardPlanItem[],
  verifiedSizesByIndex: Map<number, number>
): {
  completedIndices: number[];
  missingShards: ShardPlanItem[];
  downloadedBytes: number;
  totalDataBytes: number;
  remainingBytes: number;
} {
  const completedIndices: number[] = [];
  const missingShards: ShardPlanItem[] = [];
  let downloadedBytes = 0;
  let totalDataBytes = 0;

  for (const shard of shards) {
    totalDataBytes += shard.byteLength;
    const onDiskSize = verifiedSizesByIndex.get(shard.index);
    if (typeof onDiskSize === 'number' && onDiskSize === shard.byteLength) {
      completedIndices.push(shard.index);
      downloadedBytes += shard.byteLength;
    } else {
      missingShards.push(shard);
    }
  }

  return {
    completedIndices,
    missingShards,
    downloadedBytes,
    totalDataBytes,
    remainingBytes: Math.max(0, totalDataBytes - downloadedBytes),
  };
}

export function buildGemmaResumeState(params: {
  completedShards: number;
  totalShards: number;
  downloadedBytes: number;
  totalDataBytes: number;
  directAssetsBytes?: number;
  isFullyCached?: boolean;
}): GemmaResumeState {
  const directBytes = params.directAssetsBytes ?? 0;
  const grandTotal = params.totalDataBytes + directBytes;
  if (params.isFullyCached) {
    return {
      hasPartialDownload: false,
      completedShards: params.totalShards,
      totalShards: params.totalShards,
      downloadedBytes: grandTotal,
      totalBytes: grandTotal,
      remainingBytes: 0,
    };
  }
  const hasPartial = params.completedShards > 0 && params.completedShards < params.totalShards;
  const clampedDown = Math.min(grandTotal, Math.max(0, params.downloadedBytes));
  return {
    hasPartialDownload: hasPartial,
    completedShards: params.completedShards,
    totalShards: params.totalShards,
    downloadedBytes: clampedDown,
    totalBytes: grandTotal,
    remainingBytes: Math.max(0, grandTotal - clampedDown),
  };
}
