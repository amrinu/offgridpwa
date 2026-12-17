import React, { useEffect } from 'react';
import { DEFAULT_SHARD_COUNT } from '../storage/opfsVault';
import type {
  AiModelState,
  BrandingConfig,
  OpfsVaultState,
  PwaChangelogEntry,
  PwaUpdateManifest,
  TopicCategory,
} from '../types';

interface UpdateCenterModalProps {
  open: boolean;
  onClose: () => void;
  manifest: PwaUpdateManifest | null;
  branding: BrandingConfig;
  categories?: TopicCategory[];
  appliedKbRevision: number;
  appliedBrandingRevision: number;
  swUpdateWaiting: boolean;
  staleShards: number[];
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  effectiveOffline: boolean;
  isChecking: boolean;
  changelog: PwaChangelogEntry[];
  onCheckAndSyncAll: () => Promise<void>;
  onApplySwUpdate: () => void;
  onSyncSingleShard: (shardId: number) => Promise<void>;
}

export const UpdateCenterModal: React.FC<UpdateCenterModalProps> = ({
  open,
  onClose,
  manifest,
  branding,
  categories = [],
  appliedKbRevision,
  appliedBrandingRevision,
  swUpdateWaiting,
  staleShards,
  aiState,
  vaultState,
  effectiveOffline,
  isChecking,
  changelog,
  onCheckAndSyncAll,
  onApplySwUpdate,
  onSyncSingleShard,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const shardCount = manifest?.vault.shardCount || categories.length || DEFAULT_SHARD_COUNT;

  const remoteKbRev = manifest?.kb.revision ?? appliedKbRevision;
  const kbOutdated = remoteKbRev > appliedKbRevision;
  const remoteBrandingRev = manifest?.branding?.revision ?? appliedBrandingRevision;
  const brandingOutdated = remoteBrandingRev > appliedBrandingRevision;
  const isGemmaReady = aiState.status === 'neural-ready';
  const isShardSyncing = vaultState.syncingMode === 'single-shard';

  return (
    <div
      id="pwa-update-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-update-modal-title"
      onClick={onClose}
    >
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 id="pwa-update-modal-title">Updates &amp; Sync</h2>
            <span className="setting-hint">
              Keep your app, policy guides, and offline topic packs current without
              re-downloading your offline assistant.
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            <button
              id="btn-check-all-updates"
              type="button"
              className="btn-primary compact"
              disabled={effectiveOffline || isChecking || isShardSyncing}
              onClick={() => void onCheckAndSyncAll()}
            >
              {isChecking ? 'Checking...' : 'Check for Updates'}
            </button>
            <button
              id="btn-close-update-modal"
              type="button"
              className="btn-secondary compact"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div className="vault-modal-stack">
            {/* 1: App Version */}
            <section className="vault-section" id="plane-card-shell">
              <div className="vault-section-header">
                <h3 className="vault-section-title">App Version</h3>
                <span className={`status-chip ${swUpdateWaiting ? 'busy' : 'ready'}`}>
                  {swUpdateWaiting
                    ? 'UPDATE READY'
                    : `v${manifest?.shell.appVersion || '1.0.0'} · UP TO DATE`}
                </span>
              </div>
              <p className="vault-desc">
                Updates the app safely while keeping your saved offline assistant and policy files
                intact.
              </p>
              {swUpdateWaiting && (
                <button
                  id="btn-apply-sw-update"
                  type="button"
                  className="btn-primary compact"
                  onClick={onApplySwUpdate}
                >
                  Reload to Update
                </button>
              )}
            </section>

            {/* 2: Policy Guides */}
            <section className="vault-section" id="plane-card-kb">
              <div className="vault-section-header">
                <h3 className="vault-section-title">Policy Guides</h3>
                <span
                  id="plane-kb-status-chip"
                  className={`status-chip ${kbOutdated ? 'busy' : 'ready'}`}
                >
                  {kbOutdated
                    ? `UPDATE READY (#${appliedKbRevision} → #${remoteKbRev})`
                    : `UP TO DATE · #${appliedKbRevision}`}
                </span>
              </div>
              <p className="vault-desc">
                Updates newly added or revised organization policies right away for both online and
                offline answers — no page reload needed.
              </p>
            </section>

            {/* 3: App Appearance */}
            <section className="vault-section" id="plane-card-branding">
              <div className="vault-section-header">
                <h3 className="vault-section-title">App Name &amp; Appearance</h3>
                <span
                  id="plane-branding-status-chip"
                  className={`status-chip ${brandingOutdated ? 'busy' : 'ready'}`}
                >
                  {brandingOutdated
                    ? `UPDATE READY (#${appliedBrandingRevision} → #${remoteBrandingRev})`
                    : `UP TO DATE · #${appliedBrandingRevision}`}
                </span>
              </div>
              <p className="vault-desc">
                Active identity: <strong>{branding.appName}</strong>. Logo, colors, and starter
                questions stay saved offline.
              </p>
            </section>

            {/* 4: Offline Policy Topic Packs */}
            <section className="vault-section" id="plane-card-vault">
              <div className="vault-section-header">
                <h3 className="vault-section-title">Offline Policy Packs ({shardCount} Topics)</h3>
                <span
                  id="plane-vault-status-chip"
                  className={`status-chip ${staleShards.length > 0 ? 'busy' : 'ready'}`}
                >
                  {staleShards.length > 0
                    ? `${staleShards.length} PACK UPDATE READY`
                    : `${vaultState.syncedShards.length}/${shardCount} PACKS SAVED`}
                </span>
              </div>
              <p className="vault-desc">
                Downloads only the topic pack that changed instead of re-downloading your entire
                policy library.
              </p>
              {staleShards.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {staleShards.map((sid) => {
                    const shardMeta = manifest?.vault.shards.find((s) => s.shardId === sid);
                    const mbLabel = shardMeta
                      ? `${(shardMeta.byteLength / 1_000_000).toFixed(2)} MB`
                      : 'Update';
                    const shortName =
                      shardMeta?.shortLabel || categories[sid]?.shortLabel || `Pack ${sid + 1}`;
                    return (
                      <button
                        key={sid}
                        id={`btn-sync-stale-shard-${sid}`}
                        type="button"
                        className="btn-primary compact"
                        disabled={effectiveOffline || isShardSyncing}
                        onClick={() => void onSyncSingleShard(sid)}
                      >
                        {isShardSyncing && vaultState.currentShardIndex === sid
                          ? `Updating ${shortName}...`
                          : `Update ${shortName} Pack (${mbLabel})`}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 5: Offline Assistant */}
            <section className="vault-section" id="plane-card-model">
              <div className="vault-section-header">
                <h3 className="vault-section-title">Offline Assistant</h3>
                <span className={`status-chip ${isGemmaReady ? 'ready' : 'instant'}`}>
                  {isGemmaReady ? 'SAVED ON DEVICE ✓' : 'NOT DOWNLOADED'}
                </span>
              </div>
              <p className="vault-desc">
                Stored separately on your device so app and policy updates never erase your offline
                assistant.
              </p>
            </section>

            {/* Recent Updates */}
            <section className="vault-section" aria-labelledby="changelog-heading">
              <div className="vault-section-header">
                <h3 id="changelog-heading" className="vault-section-title">
                  Recent Updates ({changelog.length})
                </h3>
                <span className="status-chip instant">HISTORY</span>
              </div>
              <div className="sop-list" id="pwa-changelog-list">
                {changelog.map((entry) => {
                  const planeLabel =
                    entry.plane === 'system'
                      ? 'App'
                      : entry.plane === 'kb'
                        ? 'Policies'
                        : entry.plane === 'branding'
                          ? 'Appearance'
                          : entry.plane === 'vault'
                            ? 'Offline Pack'
                            : 'Settings';
                  return (
                    <div key={entry.id} className="opfs-record-item">
                      <div className="admin-kb-meta">
                        <span className="starter-program-tag">
                          {planeLabel} · #{entry.revision}
                        </span>
                        <span className="starter-lang-tag">
                          {entry.timestamp.slice(0, 19).replace('T', ' ')}Z
                        </span>
                      </div>
                      <div style={{ fontWeight: 700, fontSize: '0.83rem', marginBottom: '2px' }}>
                        {entry.title}
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--ink-muted)' }}>
                        {entry.summary}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
