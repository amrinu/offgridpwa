import React from 'react';
import {
  DEFAULT_TOPIC_CATEGORIES,
  isPolicySectionActiveForRag,
  STARTER_POLICY_SECTIONS,
} from '../data/knowledgePack';
import { GLOBAL_LANGUAGE_OPTIONS } from '../worker/retrievalEngine';
import type {
  AiModelState,
  AssistantSettings,
  GroundingMode,
  LanguageMode,
  OpfsVaultState,
  PolicySection,
  PwaUpdateManifest,
  ResponseLengthMode,
  RoutingMode,
  TopicCategory,
} from '../types';

interface SettingsModalProps {
  open: boolean;
  activeTab: 'chat' | 'vault';
  onChangeTab: (tab: 'chat' | 'vault') => void;
  onClose: () => void;
  settings: AssistantSettings;
  onUpdateSettings: (patch: Partial<AssistantSettings>) => void;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  effectiveOffline: boolean;
  simulatedOffGrid: boolean;
  onToggleSimulatedOffGrid: () => void;
  onActivateNeuralAi: () => void;
  onStartFastSync: () => void;
  onStartFull200MbSync: () => void;
  onCancelSync: () => void;
  onInspectOpfs: (target?: 'fast' | number) => void;
  onPurgeVault: () => void;
  onOpenPolicy: (sectionId: string) => void;
  onOpenAdmin: () => void;
  canAccessAdmin?: boolean;
  categories?: TopicCategory[];
  vaultManifest?: PwaUpdateManifest['vault'] | null;
  policySections?: PolicySection[];
  onResetChat: () => void;
}

function formatMB(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function formatGB(bytes: number): string {
  if (!bytes) return 'Available';
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  }
  return formatMB(bytes);
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTab,
  onChangeTab,
  onClose,
  settings,
  onUpdateSettings,
  aiState,
  vaultState,
  effectiveOffline,
  simulatedOffGrid,
  onToggleSimulatedOffGrid,
  onActivateNeuralAi,
  onStartFastSync,
  onStartFull200MbSync,
  onCancelSync,
  onInspectOpfs,
  onPurgeVault,
  onOpenPolicy,
  onOpenAdmin,
  canAccessAdmin = true,
  categories = DEFAULT_TOPIC_CATEGORIES,
  vaultManifest,
  policySections,
  onResetChat,
}) => {
  if (!open) return null;

  const allSections = policySections ?? STARTER_POLICY_SECTIONS;
  const visibleSections = allSections.filter(isPolicySectionActiveForRag);
  const shardCount = vaultManifest?.shardCount || Math.max(1, categories.length);

  const isAiBusy = aiState.status === 'downloading' || aiState.status === 'initializing';
  const isGemmaReady = aiState.status === 'neural-ready';
  const isVaultSyncing = vaultState.syncingMode !== 'idle';
  const allShardsSynced = vaultState.syncedShards.length >= shardCount;

  const totalOpfsBytes = vaultState.fastPackBytes + vaultState.totalSyncedShardBytes;
  const syncPct =
    vaultState.targetBytes > 0
      ? Math.min(100, Math.round((vaultState.progressBytes / vaultState.targetBytes) * 100))
      : Math.round((vaultState.syncedShards.length / shardCount) * 100);

  return (
    <div
      id="settings-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={onClose}
    >
      <div className="modal-sheet settings-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 id="settings-modal-title">Settings</h2>
            <div className="settings-tabs" role="tablist" aria-label="Settings sections">
              <button
                id="tab-ai-settings"
                type="button"
                role="tab"
                aria-selected={activeTab === 'chat'}
                className={`filter-pill ${activeTab === 'chat' ? 'selected' : ''}`}
                onClick={() => onChangeTab('chat')}
              >
                Preferences
              </button>
              <button
                id="tab-offline-vault"
                type="button"
                role="tab"
                aria-selected={activeTab === 'vault'}
                className={`filter-pill ${activeTab === 'vault' ? 'selected' : ''}`}
                onClick={() => onChangeTab('vault')}
              >
                Offline Storage
              </button>
            </div>
          </div>
          <button
            id="btn-close-settings"
            type="button"
            className="btn-secondary"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        <div className="modal-body">
          {activeTab === 'chat' ? (
            <div className="settings-form-stack">
              <div className="setting-row-2col">
                <div className="setting-field">
                  <label htmlFor="select-language-mode" className="setting-label">
                    Answer Language
                  </label>
                  <select
                    id="select-language-mode"
                    className="setting-select"
                    value={settings.languageMode}
                    onChange={(e) =>
                      onUpdateSettings({ languageMode: e.target.value as LanguageMode })
                    }
                  >
                    {GLOBAL_LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.mode} value={opt.mode}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="setting-field">
                  <label htmlFor="select-response-length" className="setting-label">
                    Answer Length
                  </label>
                  <select
                    id="select-response-length"
                    className="setting-select"
                    value={settings.responseLength}
                    onChange={(e) =>
                      onUpdateSettings({ responseLength: e.target.value as ResponseLengthMode })
                    }
                  >
                    <option value="concise">Short (Quick field summary)</option>
                    <option value="standard">Balanced</option>
                    <option value="detailed">Detailed (Full breakdown)</option>
                  </select>
                </div>
              </div>

              <div className="setting-field">
                <label htmlFor="select-routing-mode" className="setting-label">
                  Connection Mode
                </label>
                <select
                  id="select-routing-mode"
                  className="setting-select"
                  value={settings.routingMode}
                  onChange={(e) =>
                    onUpdateSettings({ routingMode: e.target.value as RoutingMode })
                  }
                >
                  <option value="hybrid-auto">
                    Automatic (Online when connected, offline when signal drops)
                  </option>
                  <option value="local-only">
                    Offline Only (Always answer directly on this device)
                  </option>
                </select>
                <span className="setting-hint">
                  Automatic mode gives faster answers online and switches seamlessly to your saved
                  offline assistant whenever internet drops.
                </span>
              </div>

              <div className="setting-field">
                <label htmlFor="input-custom-context" className="setting-label">
                  Your Team, Office, or Role (Optional)
                </label>
                <input
                  id="input-custom-context"
                  type="text"
                  className="setting-input"
                  placeholder="e.g., Field Operations Lead — Northern District"
                  value={settings.customContextNote}
                  onChange={(e) =>
                    onUpdateSettings({ customContextNote: e.target.value })
                  }
                />
              </div>

              <div className="setting-toggles-row">
                <label className="setting-checkbox-label">
                  <input
                    id="toggle-show-citations"
                    type="checkbox"
                    checked={settings.showCitations}
                    onChange={(e) =>
                      onUpdateSettings({ showCitations: e.target.checked })
                    }
                  />
                  <span>Show official policy links</span>
                </label>

                <label className="setting-checkbox-label">
                  <input
                    id="toggle-settings-offgrid"
                    type="checkbox"
                    checked={simulatedOffGrid}
                    onChange={onToggleSimulatedOffGrid}
                  />
                  <span>Preview offline mode</span>
                </label>
              </div>

              <details className="advanced-settings-disclosure">
                <summary>Advanced answer options</summary>
                <div className="advanced-settings-body">
                  <div className="setting-field">
                    <label htmlFor="select-grounding-mode" className="setting-label">
                      Answer Focus
                    </label>
                    <select
                      id="select-grounding-mode"
                      className="setting-select"
                      value={settings.groundingMode}
                      onChange={(e) =>
                        onUpdateSettings({ groundingMode: e.target.value as GroundingMode })
                      }
                    >
                      <option value="factual-rag">
                        Standard (Policies + helpful follow-ups)
                      </option>
                      <option value="strict-sop">
                        Strict Policy Only (Only official policies)
                      </option>
                      <option value="conversational">
                        Open Assistant (General writing &amp; drafting help)
                      </option>
                    </select>
                  </div>

                  <div className="setting-field">
                    <div className="setting-label-row">
                      <label htmlFor="input-temperature" className="setting-label">
                        Wording Flexibility
                      </label>
                      <span className="setting-mono-val">{settings.temperature.toFixed(2)}</span>
                    </div>
                    <input
                      id="input-temperature"
                      type="range"
                      min={0}
                      max={0.7}
                      step={0.1}
                      value={settings.temperature}
                      onChange={(e) =>
                        onUpdateSettings({ temperature: Number(e.target.value) })
                      }
                      className="setting-range"
                    />
                    <div className="setting-range-captions">
                      <span>Strict &amp; exact</span>
                      <span>More conversational</span>
                    </div>
                  </div>
                </div>
              </details>

              <div className="setting-actions-footer">
                <button
                  id="btn-settings-clear-chat"
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    onResetChat();
                    onClose();
                  }}
                >
                  Clear Chat History
                </button>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {canAccessAdmin && (
                    <button
                      id="btn-settings-open-admin"
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        onClose();
                        onOpenAdmin();
                      }}
                    >
                      Open Admin
                    </button>
                  )}
                  <button
                    id="btn-jump-to-vault"
                    type="button"
                    className="btn-primary"
                    onClick={() => onChangeTab('vault')}
                  >
                    Offline Storage
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="vault-modal-stack">
              {/* Section 1: Offline Assistant */}
              <section className="vault-section" aria-labelledby="ai-engine-heading">
                <div className="vault-section-header">
                  <h3 id="ai-engine-heading" className="vault-section-title">
                    1. Offline Assistant
                  </h3>
                  <span
                    id="ai-engine-status-chip"
                    data-ai-status={aiState.status}
                    className={`status-chip ${
                      isGemmaReady ? 'ready' : isAiBusy ? 'busy' : 'instant'
                    }`}
                  >
                    {isGemmaReady
                      ? 'READY OFFLINE'
                      : isAiBusy
                        ? `${aiState.progressPct}% SAVING`
                        : 'NOT DOWNLOADED'}
                  </span>
                </div>

                <p className="vault-desc">{aiState.statusText}</p>

                {(isAiBusy || isGemmaReady) && (
                  <div className="progress-track" aria-label="Offline assistant download progress">
                    <div
                      className={`progress-fill ${isGemmaReady ? 'emerald' : ''}`}
                      style={{
                        transform: `scaleX(${(isGemmaReady ? 100 : aiState.progressPct) / 100})`,
                      }}
                    />
                  </div>
                )}

                {aiState.error && <div className="error-note">{aiState.error}</div>}

                {!isGemmaReady ? (
                  <button
                    id="btn-modal-activate-gemma"
                    type="button"
                    className="btn-primary"
                    disabled={isAiBusy || (effectiveOffline && !aiState.cachedInBrowser)}
                    onClick={onActivateNeuralAi}
                  >
                    {isAiBusy
                      ? `Downloading Offline Assistant (${aiState.progressPct}%)...`
                      : aiState.cachedInBrowser
                        ? 'Start Saved Offline Assistant'
                        : 'Download Offline Assistant'}
                  </button>
                ) : (
                  <div className="kv-metrics">
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Offline Assistant</div>
                      <div className="kv-metric-value">Saved &amp; Ready</div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Internet Needed</div>
                      <div className="kv-metric-value">None (Runs on Device)</div>
                    </div>
                  </div>
                )}
              </section>

              {/* Section 2: Saved Policy Library */}
              <section className="vault-section" aria-labelledby="opfs-vault-heading">
                <div className="vault-section-header">
                  <h3 id="opfs-vault-heading" className="vault-section-title">
                    2. Saved Policy Library ({allSections.length} Guides)
                  </h3>
                  <span
                    id="opfs-status-chip"
                    data-vault-verified={allShardsSynced ? 'true' : 'false'}
                    className={`status-chip ${
                      allShardsSynced ? 'ready' : isVaultSyncing ? 'busy' : 'instant'
                    }`}
                  >
                    {allShardsSynced
                      ? 'ALL PACKS SAVED'
                      : isVaultSyncing
                        ? `${syncPct}% SAVING`
                        : `${formatMB(totalOpfsBytes)} SAVED`}
                  </span>
                </div>

                <p className="vault-desc">
                  Saves the full text of your organization&apos;s policy library on this device
                  across {shardCount} topic packs so you can search and read them anytime without
                  internet.
                </p>

                <div className="kv-metrics">
                  <div className="kv-metric-box">
                    <div className="kv-metric-label">Saved Policy Guides</div>
                    <div id="metric-opfs-stored" className="kv-metric-value">
                      {formatMB(totalOpfsBytes)}
                    </div>
                  </div>
                  <div className="kv-metric-box">
                    <div className="kv-metric-label">Offline Assistant</div>
                    <div id="metric-gemma-stored" className="kv-metric-value">
                      {isGemmaReady || aiState.cachedInBrowser
                        ? '859.1 MB · Saved'
                        : '0.0 MB · Not saved'}
                    </div>
                  </div>
                  <div className="kv-metric-box">
                    <div className="kv-metric-label">App Storage / Free Space</div>
                    <div id="metric-storage-free" className="kv-metric-value">
                      {vaultState.quotaTotalBytes > 0
                        ? `${formatMB(vaultState.quotaUsageBytes)} · ${formatGB(
                            Math.max(0, vaultState.quotaTotalBytes - vaultState.quotaUsageBytes)
                          )} free`
                        : formatMB(vaultState.quotaUsageBytes)}
                    </div>
                  </div>
                  <div className="kv-metric-box">
                    <div className="kv-metric-label">Device Storage Protection</div>
                    <div id="metric-storage-quota" className="kv-metric-value">
                      {formatGB(vaultState.quotaTotalBytes)} ·{' '}
                      {vaultState.persisted ? 'Protected ✓' : 'Standard'}
                    </div>
                  </div>
                </div>

                {isVaultSyncing && (
                  <>
                    <div className="progress-track" aria-label="Policy library download progress">
                      <div
                        className="progress-fill"
                        style={{ transform: `scaleX(${syncPct / 100})` }}
                      />
                    </div>
                    <div className="sync-speed-row">
                      <span>
                        {formatMB(vaultState.progressBytes)} / {formatMB(vaultState.targetBytes)}
                      </span>
                      <span>{vaultState.throughputMBps} MB/s</span>
                    </div>
                  </>
                )}

                <div className="shard-grid" aria-label={`Policy topic packs (${shardCount} packs)`}>
                  {Array.from({ length: shardCount }, (_, idx) => {
                    const isSynced = vaultState.syncedShards.includes(idx);
                    const isActive =
                      vaultState.syncingMode === 'full-vault' &&
                      vaultState.currentShardIndex === idx;
                    const manifestShard = vaultManifest?.shards?.[idx];
                    const cat = categories[idx];
                    const topicTip = `Pack ${idx + 1}: ${manifestShard?.title || cat?.label || `Topic ${idx + 1}`}`;
                    const shortTag =
                      manifestShard?.shortLabel || cat?.shortLabel || `Pack ${idx + 1}`;
                    if (isSynced) {
                      return (
                        <button
                          key={idx}
                          id={`shard-badge-${idx}`}
                          type="button"
                          className="shard-cell synced interactive"
                          title={`${topicTip} — Click to browse saved guides`}
                          onClick={() => onInspectOpfs(idx)}
                        >
                          {shortTag} ✓
                        </button>
                      );
                    }
                    return (
                      <div
                        key={idx}
                        id={`shard-badge-${idx}`}
                        className={`shard-cell ${isActive ? 'active' : ''}`}
                        title={topicTip}
                      >
                        {shortTag}
                      </div>
                    );
                  })}
                </div>

                {vaultState.error && <div className="error-note">{vaultState.error}</div>}

                {isVaultSyncing ? (
                  <button
                    id="btn-pause-sync"
                    type="button"
                    className="btn-secondary"
                    onClick={onCancelSync}
                  >
                    Pause Download
                  </button>
                ) : (
                  <div className="vault-btn-stack">
                    <button
                      id="btn-sync-fast-pack"
                      type="button"
                      className="btn-secondary"
                      disabled={effectiveOffline}
                      onClick={onStartFastSync}
                    >
                      {vaultState.fastPackSynced
                        ? `Quick Index Saved (${formatMB(vaultState.fastPackBytes)} ✓)`
                        : 'Save Quick Search Index'}
                    </button>

                    <button
                      id="btn-sync-full-vault"
                      type="button"
                      className="btn-primary"
                      disabled={effectiveOffline || allShardsSynced}
                      onClick={onStartFull200MbSync}
                    >
                      {allShardsSynced
                        ? `All ${shardCount} Topic Packs Saved ✓`
                        : vaultState.syncedShards.length > 0
                          ? `Resume Policy Download (${vaultState.syncedShards.length}/${shardCount} Packs Saved)`
                          : `Save All ${shardCount} Policy Topic Packs`}
                    </button>
                  </div>
                )}

                {(vaultState.fastPackSynced || vaultState.syncedShards.length > 0) && (
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      id="btn-inspect-opfs"
                      type="button"
                      className="btn-secondary"
                      style={{ flex: 1 }}
                      onClick={() => onInspectOpfs()}
                    >
                      Browse Saved Files
                    </button>
                    <button
                      id="btn-purge-opfs"
                      type="button"
                      className="btn-secondary"
                      onClick={onPurgeVault}
                    >
                      Clear Saved Data
                    </button>
                  </div>
                )}
              </section>

              {/* Section 3: Offline Policy Guides */}
              <section className="vault-section" aria-labelledby="sop-library-heading">
                <div className="vault-section-header">
                  <h3 id="sop-library-heading" className="vault-section-title">
                    3. Active Policy Guides ({visibleSections.length})
                  </h3>
                  <span className="status-chip ready">AVAILABLE OFFLINE</span>
                </div>
                <div className="sop-list">
                  {visibleSections.map((sec) => (
                    <button
                      key={sec.id}
                      id={`manual-open-${sec.id}`}
                      type="button"
                      className="sop-item-btn"
                      onClick={() => {
                        onClose();
                        onOpenPolicy(sec.id);
                      }}
                    >
                      <span className="sop-item-code">
                        {sec.documentCode} · {sec.sectionCode}
                      </span>
                      <span className="sop-item-title">{sec.sectionTitle}</span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
