import React, { useEffect, useState } from 'react';
import {
  DEFAULT_FAST_PACK_BYTES,
  DEFAULT_SHARD_BYTES,
  DEFAULT_SHARD_COUNT,
  DEFAULT_TOTAL_VAULT_BYTES,
} from '../storage/opfsVault';
import type { AiModelState, BrandingConfig, OpfsVaultState, PwaUpdateManifest } from '../types';
import { IconCheck, IconDownload, IconShield, IconSparkle, IconZap } from './Icons';

interface OfflineOnboardingModalProps {
  open: boolean;
  branding: BrandingConfig;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  vaultManifest?: PwaUpdateManifest['vault'] | null;
  totalGuideCount?: number;
  kbUpToDate: boolean;
  appliedKbRevision: number;
  remoteKbRevision: number;
  staleShards: number[];
  isRunningAll: boolean;
  activeStepText: string | null;
  wakeLockActive: boolean;
  onDownloadAll: () => void;
  onPauseAll: () => void;
  onCompleteContinue: () => void;
  onConfirmOnlineOnly: () => void;
}

function formatMbRounded(bytes: number): number {
  return Math.max(0, Math.round(bytes / 1_000_000));
}

export const OfflineOnboardingModal: React.FC<OfflineOnboardingModalProps> = ({
  open,
  branding,
  aiState,
  vaultState,
  vaultManifest,
  totalGuideCount = 17,
  kbUpToDate,
  appliedKbRevision,
  remoteKbRevision,
  staleShards,
  isRunningAll,
  activeStepText,
  wakeLockActive,
  onDownloadAll,
  onPauseAll,
  onCompleteContinue,
  onConfirmOnlineOnly,
}) => {
  const [stepView, setStepView] = useState<'checklist' | 'online-risk'>('checklist');

  useEffect(() => {
    if (open) {
      setStepView('checklist');
    }
  }, [open]);

  if (!open) return null;

  const shardCount = vaultManifest?.shardCount || DEFAULT_SHARD_COUNT;
  const expectedFastBytes = vaultManifest?.fastPackBytes || DEFAULT_FAST_PACK_BYTES;
  const expectedVaultShardsBytes =
    vaultManifest?.shards?.reduce((sum, s) => sum + s.byteLength, 0) || DEFAULT_TOTAL_VAULT_BYTES;
  const avgShardBytes = Math.round(expectedVaultShardsBytes / shardCount) || DEFAULT_SHARD_BYTES;
  const totalVaultLabelMb = Math.max(
    0.1,
    (expectedFastBytes + expectedVaultShardsBytes) / 1_000_000
  ).toFixed(1);

  const missingFastPack = !vaultState.fastPackSynced;
  const missingVaultCount = Math.max(0, shardCount - vaultState.syncedShards.length);
  const staleVaultCount = staleShards.length;
  const upToDateVaultShards = Math.max(0, vaultState.syncedShards.length - staleVaultCount);

  const vaultRemainingBytes =
    (missingFastPack ? expectedFastBytes : 0) +
    (missingVaultCount + staleVaultCount) * avgShardBytes;
  const vaultReady = vaultRemainingBytes === 0;

  const gemmaReady = aiState.status === 'neural-ready';
  const gemmaCached = gemmaReady || aiState.cachedInBrowser;
  const resumeState = aiState.resumeState;
  const gemmaPartial = !gemmaCached && Boolean(resumeState?.hasPartialDownload);
  const gemmaTotalBytes = resumeState?.totalBytes || aiState.totalBytes || 960_000_000;
  const gemmaDownloadedBytes = gemmaCached
    ? gemmaTotalBytes
    : Math.max(aiState.downloadedBytes, resumeState?.downloadedBytes ?? 0);
  const gemmaRemainingBytes = gemmaCached
    ? 0
    : Math.max(0, gemmaTotalBytes - gemmaDownloadedBytes);

  const totalRemainingBytes = vaultRemainingBytes + gemmaRemainingBytes;
  const totalRemainingMb = formatMbRounded(totalRemainingBytes);

  const isBusy =
    isRunningAll ||
    vaultState.syncingMode !== 'idle' ||
    aiState.status === 'downloading' ||
    aiState.status === 'initializing';

  const allReady = kbUpToDate && vaultReady && gemmaReady;
  const hasPartialProgress =
    gemmaPartial ||
    aiState.status === 'paused' ||
    (vaultState.syncedShards.length > 0 && !vaultReady);
  const isUpdateOnly = gemmaCached && (!kbUpToDate || !vaultReady);

  // Unified overall download progress across Policy Vault + on-device Gemma 3 (~960 MB)
  const totalFootprintBytes = expectedFastBytes + expectedVaultShardsBytes + gemmaTotalBytes;
  const liveVaultBytes =
    vaultState.syncingMode === 'fast'
      ? Math.min(expectedFastBytes, vaultState.progressBytes) +
        vaultState.totalSyncedShardBytes
      : vaultState.syncingMode === 'full-vault'
        ? vaultState.fastPackBytes + Math.max(vaultState.totalSyncedShardBytes, vaultState.progressBytes)
        : vaultState.fastPackBytes + vaultState.totalSyncedShardBytes;
  const overallDoneBytes = Math.min(totalFootprintBytes, liveVaultBytes + gemmaDownloadedBytes);
  const overallPct = allReady
    ? 100
    : Math.min(99, Math.max(0, Math.round((overallDoneBytes / Math.max(1, totalFootprintBytes)) * 100)));

  const ctaLabel = hasPartialProgress
    ? `Resume Offline Download (~${Math.max(1, totalRemainingMb)} MB left)`
    : isUpdateOnly
      ? `Update Offline Package (~${Math.max(1, totalRemainingMb)} MB)`
      : `Download Everything for Offline (~${Math.max(1, totalRemainingMb)} MB)`;

  const logoSrc = branding.logoDataUrl || '/icons/icon.svg';

  return (
    <div
      id="offline-onboarding-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-onboarding-title"
    >
      <div className="modal-sheet onboarding-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header onboarding-header">
          <div className="onboarding-brand-row">
            <img
              src={logoSrc}
              alt={`${branding.appName} logo`}
              className="onboarding-emblem"
              width={36}
              height={36}
            />
            <div>
              <h2 id="offline-onboarding-title">
                {allReady
                  ? `${branding.appName} Is Ready Offline`
                  : stepView === 'online-risk'
                    ? 'Continue Online Only?'
                    : hasPartialProgress
                      ? `Resume ${branding.appName} Offline Setup`
                      : `Use ${branding.appName} Offline`}
              </h2>
            </div>
          </div>
        </div>

        <div className="modal-body">
          {stepView === 'online-risk' ? (
            <div className="onboarding-stack" id="onboarding-online-risk-panel">
              <div className="onboarding-risk-callout" role="alert">
                <div className="onboarding-risk-title">
                  <IconShield size={16} />
                  <span>Internet Required If You Skip</span>
                </div>
                <p>
                  Without saving offline files, <strong>{branding.appName}</strong> needs an
                  internet connection and{' '}
                  <strong>cannot answer policy questions when mobile signal or internet drops</strong>{' '}
                  (such as in remote areas, field sites, or during severe weather).
                </p>
                <p style={{ marginBottom: 0 }}>
                  You can set up or resume offline access anytime from the{' '}
                  <strong>Offline Access</strong> card in the sidebar.
                </p>
              </div>

              <div className="onboarding-actions-col">
                <button
                  id="btn-onboarding-back-to-download"
                  type="button"
                  className="btn-primary onboarding-cta-lg"
                  onClick={() => setStepView('checklist')}
                >
                  <IconZap size={15} />
                  <span>Download Offline Mode</span>
                </button>
                <button
                  id="btn-onboarding-confirm-online-only"
                  type="button"
                  className="btn-secondary onboarding-cta-lg"
                  onClick={onConfirmOnlineOnly}
                >
                  Continue Online Only
                </button>
              </div>
            </div>
          ) : (
            <div className="onboarding-stack">
              {allReady ? (
                <div className="onboarding-success-banner" id="onboarding-complete-banner">
                  <IconCheck size={18} />
                  <div>
                    <strong>Ready to Use Without Internet</strong>
                    <div className="setting-hint">
                      All {totalGuideCount} policy guides ({totalVaultLabelMb} MB) and the offline
                      assistant are saved on this device.
                    </div>
                  </div>
                </div>
              ) : (
                <p className="onboarding-lead">
                  Download the policy guides and offline assistant once so you can use{' '}
                  {branding.appName} anytime — even with no signal.
                </p>
              )}

              {/* Auto-Sensed 3-Step Offline Setup Checklist */}
              <div className="onboarding-checklist" id="onboarding-auto-sense-list">
                <div className="onboarding-check-row">
                  <div className="onboarding-check-main">
                    <span className="onboarding-check-title">
                      1. Latest Policy Updates
                    </span>
                    <span className="onboarding-check-sub">
                      {kbUpToDate
                        ? `Up to date (version #${appliedKbRevision})`
                        : `New updates available (version #${appliedKbRevision} → #${remoteKbRevision})`}
                    </span>
                  </div>
                  <span className={`status-chip ${kbUpToDate ? 'ready' : 'busy'}`}>
                    {kbUpToDate ? '✓ UP TO DATE' : '↑ UPDATE READY'}
                  </span>
                </div>

                <div className="onboarding-check-row">
                  <div className="onboarding-check-main">
                    <span className="onboarding-check-title">
                      2. Full Policy Library (~{totalVaultLabelMb} MB · {totalGuideCount} guides)
                    </span>
                    <span className="onboarding-check-sub">
                      {vaultReady
                        ? `All ${shardCount}/${shardCount} topic packs saved on this device`
                        : staleVaultCount > 0
                          ? `${upToDateVaultShards}/${shardCount} up to date · ${staleVaultCount} pack update(s) ready`
                          : vaultState.syncedShards.length > 0
                            ? `${vaultState.syncedShards.length}/${shardCount} topic packs saved (${(vaultRemainingBytes / 1_000_000).toFixed(1)} MB left)`
                            : `Not downloaded yet (${totalGuideCount} policy guides)`}
                    </span>
                  </div>
                  <span
                    className={`status-chip ${
                      vaultReady
                        ? 'ready'
                        : vaultState.syncedShards.length > 0 || staleVaultCount > 0
                          ? 'busy'
                          : 'instant'
                    }`}
                  >
                    {vaultReady
                      ? '✓ SAVED'
                      : staleVaultCount > 0
                        ? `↑ ${staleVaultCount} UPDATE`
                        : vaultState.syncedShards.length > 0
                          ? `↻ RESUME (${vaultState.syncedShards.length}/${shardCount})`
                          : '○ NOT SAVED'}
                  </span>
                </div>

                <div className="onboarding-check-row">
                  <div className="onboarding-check-main">
                    <span className="onboarding-check-title">
                      3. Offline Assistant (~960 MB)
                    </span>
                    <span className="onboarding-check-sub">
                      {gemmaReady
                        ? 'Ready on this device — works with no internet'
                        : gemmaCached
                          ? 'Saved on this device; starting up...'
                          : gemmaPartial && resumeState
                            ? `Partially saved (${resumeState.completedShards}/${resumeState.totalShards} parts · ${formatMbRounded(gemmaRemainingBytes)} MB left)`
                            : 'One-time download so answers work without internet'}
                    </span>
                  </div>
                  <span
                    id="onboarding-gemma-status"
                    className={`status-chip ${
                      gemmaReady ? 'ready' : gemmaPartial || isBusy ? 'busy' : 'instant'
                    }`}
                  >
                    {gemmaReady
                      ? '✓ READY'
                      : gemmaPartial && resumeState
                        ? `↻ RESUME (${resumeState.completedShards}/${resumeState.totalShards})`
                        : isBusy
                          ? `${aiState.progressPct}%`
                          : '○ NOT SAVED'}
                  </span>
                </div>
              </div>

              {/* Stay-Awake & Realistic Duration Advisory Box */}
              {!allReady && (
                <div className="onboarding-advisory-box" id="onboarding-stay-awake-advisory">
                  <div className="onboarding-advisory-head">
                    <span>
                      <strong>Download Size:</strong> ~{Math.max(1, totalRemainingMb)} MB · ~1 to 5
                      min on Wi-Fi (longer on mobile data)
                    </span>
                    {wakeLockActive && (
                      <span className="status-chip ready" id="onboarding-wakelock-chip">
                        Screen kept awake
                      </span>
                    )}
                  </div>
                  <p style={{ margin: 0 }}>
                    Depending on your connection, this one-time download may take a few minutes.{' '}
                    <strong>Please keep this screen open and unlocked</strong> while it finishes. If
                    your signal drops or you pause, your progress is saved automatically so you can{' '}
                    <strong>continue where you left off</strong>.
                  </p>
                </div>
              )}

              {/* Unified Single Progress Bar during active download or paused partial progress */}
              {(isBusy || hasPartialProgress) && !allReady && (
                <div className="onboarding-progress-box" id="onboarding-progress-box">
                  <div className="onboarding-progress-meta">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <IconSparkle size={13} />
                      <span>{activeStepText || aiState.statusText}</span>
                    </span>
                    <span className="setting-mono-val">{overallPct}%</span>
                  </div>
                  <div className="progress-track" aria-label="Unified offline download progress">
                    <div
                      className={`progress-fill ${overallPct >= 100 ? 'emerald' : ''}`}
                      style={{ transform: `scaleX(${overallPct / 100})` }}
                    />
                  </div>
                  <div className="sync-speed-row">
                    <span>
                      {formatMbRounded(overallDoneBytes)} MB / {formatMbRounded(totalFootprintBytes)} MB
                      saved on device
                    </span>
                    <span>
                      {vaultState.throughputMBps > 0
                        ? `${vaultState.throughputMBps} MB/s`
                        : 'Auto-resumes if interrupted'}
                    </span>
                  </div>
                </div>
              )}

              {aiState.error && <div className="error-note">{aiState.error}</div>}
              {vaultState.error && <div className="error-note">{vaultState.error}</div>}

              {/* Actions */}
              <div className="onboarding-actions-col">
                {allReady ? (
                  <button
                    id="btn-onboarding-complete-continue"
                    type="button"
                    className="btn-primary onboarding-cta-lg"
                    onClick={onCompleteContinue}
                  >
                    <IconCheck size={16} />
                    <span>Continue</span>
                  </button>
                ) : isBusy ? (
                  <button
                    id="btn-onboarding-pause"
                    type="button"
                    className="btn-secondary onboarding-cta-lg"
                    onClick={onPauseAll}
                  >
                    Pause &amp; Resume Later
                  </button>
                ) : (
                  <>
                    <button
                      id="btn-onboarding-download-all"
                      type="button"
                      className="btn-primary onboarding-cta-lg"
                      onClick={onDownloadAll}
                    >
                      <IconDownload size={16} />
                      <span>{ctaLabel}</span>
                    </button>

                    <button
                      id="btn-onboarding-skip-online"
                      type="button"
                      className="onboarding-skip-link"
                      onClick={() => setStepView('online-risk')}
                    >
                      Continue Online Only
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
