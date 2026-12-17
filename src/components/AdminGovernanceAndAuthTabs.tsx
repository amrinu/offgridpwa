import React, { useState } from 'react';
import { DEFAULT_SHARD_COUNT } from '../storage/opfsVault';
import type {
  AdminConsoleState,
  AiModelState,
  GuardrailMode,
  OpfsVaultState,
  PwaUpdateManifest,
  ReleaseBumpType,
  RoutingMode,
} from '../types';

export const AdminGovernanceTab: React.FC<{
  adminState: AdminConsoleState;
  aiState: AiModelState;
  govRouting: RoutingMode;
  govGuardrail: GuardrailMode;
  govTokenCap: number;
  govBanner: string;
  govPersonaNote: string;
  busy: boolean;
  onChangeRouting: (mode: RoutingMode) => void;
  onChangeGuardrail: (mode: GuardrailMode) => void;
  onChangeTokenCap: (cap: number) => void;
  onChangeBanner: (banner: string) => void;
  onChangePersonaNote: (note: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onOpenAccessTab?: () => void;
}> = ({
  adminState,
  aiState,
  govRouting,
  govGuardrail,
  govTokenCap,
  govBanner,
  govPersonaNote,
  busy,
  onChangeRouting,
  onChangeGuardrail,
  onChangeTokenCap,
  onChangeBanner,
  onChangePersonaNote,
  onSubmit,
  onOpenAccessTab,
}) => (
  <div className="vault-modal-stack">
    <form className="admin-panel-card" onSubmit={onSubmit}>
      <div className="vault-section-header">
        <h3 className="vault-section-title">Assistant Rules &amp; Off-Topic Replies</h3>
        <span className="status-chip ready">
          {aiState.status === 'neural-ready'
            ? 'ONLINE + OFFLINE READY'
            : 'ONLINE LIVE · OFFLINE OPTIONAL'}
        </span>
      </div>

      <div className="kv-metrics">
        <div className="kv-metric-box">
          <div className="kv-metric-label">Online Cloud AI Provider</div>
          <div className="kv-metric-value">
            {adminState.aiProvider?.cloudAvailable
              ? adminState.aiProvider.modelLabel
              : 'Offline-Only Mode (No cloud API key required)'}
          </div>
        </div>
        <div className="kv-metric-box">
          <div className="kv-metric-label">Offline Assistant</div>
          <div className="kv-metric-value">
            {aiState.status === 'neural-ready'
              ? 'Saved & ready on this device'
              : 'Available to download for offline use'}
          </div>
        </div>
      </div>

      <div className="setting-row-2col">
        <div className="setting-field">
          <label htmlFor="admin-select-routing" className="setting-label">
            Default Connection Mode
          </label>
          <select
            id="admin-select-routing"
            className="setting-select"
            value={govRouting}
            onChange={(e) => onChangeRouting(e.target.value as RoutingMode)}
          >
            <option value="hybrid-auto">
              Automatic (Online when connected, offline when signal drops)
            </option>
            <option value="local-only">
              Offline Only (Always answer on the user&apos;s device)
            </option>
          </select>
        </div>

        <div className="setting-field">
          <label htmlFor="admin-select-guardrail" className="setting-label">
            Off-Topic Guardrail Policy
          </label>
          <select
            id="admin-select-guardrail"
            className="setting-select"
            value={govGuardrail}
            onChange={(e) => onChangeGuardrail(e.target.value as GuardrailMode)}
          >
            <option value="warm-smart-pivot">
              Friendly Redirect (Polite reminder to ask organization policy questions)
            </option>
            <option value="strict-refusal">Short Policy-Only Notice</option>
            <option value="open">Open Assistant (Allow general operational questions)</option>
          </select>
        </div>
      </div>

      <div className="setting-field">
        <div className="setting-label-row">
          <label htmlFor="admin-input-token-cap" className="setting-label">
            Maximum Length for Off-Topic Replies
          </label>
          <span className="setting-mono-val">{govTokenCap} tokens</span>
        </div>
        <input
          id="admin-input-token-cap"
          type="range"
          min={40}
          max={95}
          step={5}
          value={govTokenCap}
          onChange={(e) => onChangeTokenCap(Number(e.target.value))}
          className="setting-range"
        />
      </div>

      <div className="setting-row-2col">
        <div className="setting-field">
          <label htmlFor="admin-input-banner" className="setting-label">
            Announcement Banner (Optional)
          </label>
          <input
            id="admin-input-banner"
            type="text"
            className="setting-input"
            placeholder="e.g., Weather Advisory: Force Majeure rules (EMG-2026-01) active across all sites"
            value={govBanner}
            onChange={(e) => onChangeBanner(e.target.value)}
          />
        </div>

        <div className="setting-field">
          <label htmlFor="admin-input-persona" className="setting-label">
            Assistant Tone Guidance (Optional)
          </label>
          <input
            id="admin-input-persona"
            type="text"
            className="setting-input"
            placeholder="e.g., Provide concise step-by-step checklists for frontline staff"
            value={govPersonaNote}
            onChange={(e) => onChangePersonaNote(e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button id="btn-save-governance" type="submit" className="btn-primary" disabled={busy}>
          Save Rules
        </button>
      </div>
    </form>

    {/* Access & Roles Card */}
    <section
      id="admin-auth-readiness-card"
      className="admin-panel-card"
      aria-labelledby="auth-ready-heading"
    >
      <div className="vault-section-header">
        <h3 id="auth-ready-heading" className="vault-section-title">
          Admin Access &amp; Roles
        </h3>
        <span className="status-chip ready">
          {adminState.auth.authMode === 'bypass-prepared'
            ? 'OPEN PREVIEW'
            : 'ROLE-BASED ACCESS ACTIVE'}
        </span>
      </div>

      <p className="vault-desc">
        {adminState.auth.authMode === 'bypass-prepared'
          ? 'Open access is enabled for local testing. In production, only accounts assigned a role in Users & Roles can open Admin.'
          : 'Only assigned accounts saved in the database can open the Admin console. Super Admins can add, change, pause, or remove admin accounts from Users & Roles.'}
      </p>

      <div className="kv-metrics">
        <div className="kv-metric-box">
          <div className="kv-metric-label">Signed-In User</div>
          <div className="kv-metric-value">
            {adminState.auth.operatorName
              ? `${adminState.auth.operatorName} (${adminState.auth.operatorEmail || 'N/A'})`
              : adminState.auth.operatorEmail || 'N/A'}
          </div>
        </div>
        <div className="kv-metric-box">
          <div className="kv-metric-label">Access Mode &amp; Role</div>
          <div className="kv-metric-value">
            {adminState.auth.authMode} · {adminState.auth.role}
          </div>
        </div>
      </div>

      <div className="md-table-wrap">
        <table className="rbac-table" aria-label="Prepared Admin Roles">
          <thead>
            <tr>
              <th>Role</th>
              <th>Title</th>
              <th>What They Can Do</th>
            </tr>
          </thead>
          <tbody>
            {adminState.auth.rbacMatrix.map((row) => (
              <tr key={row.role}>
                <td>
                  <code>{row.role}</code>
                </td>
                <td>{row.label}</td>
                <td>{row.permissions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {onOpenAccessTab && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
          <button
            id="btn-jump-to-rbac"
            type="button"
            className="btn-secondary compact"
            onClick={onOpenAccessTab}
          >
            Manage Users &amp; Roles →
          </button>
        </div>
      )}
    </section>
  </div>
);

export const AdminVaultAndAuthTab: React.FC<{
  adminState: AdminConsoleState;
  updateManifest: PwaUpdateManifest | null;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  effectiveOffline: boolean;
  totalOpfsMb: string;
  onActivateNeuralAi: () => void;
  onStartFastSync: () => void;
  onStartFull200MbSync: () => void;
  onBumpShardRevision: (shardId: number) => Promise<void>;
  onPublishSystemRelease: (params: {
    releaseType: ReleaseBumpType;
    title: string;
    summary: string;
    highlights: string[];
  }) => Promise<void>;
}> = ({
  adminState,
  updateManifest,
  aiState,
  vaultState,
  effectiveOffline,
  totalOpfsMb,
  onActivateNeuralAi,
  onStartFastSync,
  onStartFull200MbSync,
  onBumpShardRevision,
  onPublishSystemRelease,
}) => {
  const isGemmaReady = aiState.status === 'neural-ready';
  const isAiBusy = aiState.status === 'downloading' || aiState.status === 'initializing';
  const shardCount =
    updateManifest?.vault.shardCount || adminState.stats.shardCount || DEFAULT_SHARD_COUNT;
  const [relType, setRelType] = useState<ReleaseBumpType>('patch');
  const [relTitle, setRelTitle] = useState('');
  const [relHighlights, setRelHighlights] = useState('');

  return (
    <div className="vault-modal-stack">
      {/* Live Versions Overview */}
      <section className="admin-panel-card" id="admin-five-plane-dashboard">
        <div className="vault-section-header">
          <h3 className="vault-section-title">Current App &amp; Policy Versions</h3>
          <span className="status-chip ready">LIVE SYNC ACTIVE</span>
        </div>

        <div className="planes-grid">
          <div className="kv-metric-box">
            <div className="kv-metric-label">App Version</div>
            <div className="kv-metric-value">v{updateManifest?.shell.appVersion || '1.0.0'}</div>
          </div>
          <div className="kv-metric-box">
            <div className="kv-metric-label">Policy Library</div>
            <div className="kv-metric-value">
              #{adminState.kbRevision ?? 1} · {adminState.stats.enabledSections} Active Guides
            </div>
          </div>
          <div className="kv-metric-box">
            <div className="kv-metric-label">App Appearance</div>
            <div className="kv-metric-value">
              #{adminState.branding.revision} · {adminState.branding.appName}
            </div>
          </div>
          <div className="kv-metric-box">
            <div className="kv-metric-label">Saved on This Device</div>
            <div className="kv-metric-value">
              {totalOpfsMb} MB Guides · {isGemmaReady ? 'Assistant Ready ✓' : 'Not Downloaded'}
            </div>
          </div>
        </div>
      </section>

      {/* Notify Users of an App Update */}
      <form
        id="admin-system-release-card"
        className="admin-panel-card"
        onSubmit={async (e) => {
          e.preventDefault();
          const lines = relHighlights
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          await onPublishSystemRelease({
            releaseType: relType,
            title: relTitle.trim() || `${adminState.branding.appName} Update`,
            summary:
              lines[0] || 'New app improvements are ready for connected field devices.',
            highlights:
              lines.length > 0
                ? lines
                : [
                    'Improved reliability and faster answers',
                    'Keeps your saved offline assistant and policy guides intact',
                  ],
          });
          setRelTitle('');
          setRelHighlights('');
        }}
      >
        <div className="vault-section-header">
          <h3 className="vault-section-title">Notify Users of an App Update</h3>
          <span className="status-chip ready">KEEPS OFFLINE FILES SAFE</span>
        </div>

        <div className="setting-row-2col">
          <div className="setting-field">
            <label htmlFor="admin-release-type" className="setting-label">
              Update Type
            </label>
            <select
              id="admin-release-type"
              className="setting-select"
              value={relType}
              onChange={(e) => setRelType(e.target.value as ReleaseBumpType)}
            >
              <option value="patch">Small Fix (Bug fixes &amp; polish)</option>
              <option value="minor">New Feature (New tools or updates)</option>
              <option value="major">Major Release (Big milestone)</option>
            </select>
          </div>

          <div className="setting-field">
            <label htmlFor="admin-release-title" className="setting-label">
              Update Title
            </label>
            <input
              id="admin-release-title"
              type="text"
              className="setting-input"
              placeholder="e.g., Faster Field Answers & Low-Signal Improvements"
              value={relTitle}
              onChange={(e) => setRelTitle(e.target.value)}
            />
          </div>
        </div>

        <div className="setting-field">
          <label htmlFor="admin-release-highlights" className="setting-label">
            What&apos;s New (1 short bullet per line shown in the user update popup)
          </label>
          <textarea
            id="admin-release-highlights"
            className="admin-textarea"
            placeholder={'Faster answers on weak signal\nKeeps saved offline assistant and policy guides'}
            value={relHighlights}
            onChange={(e) => setRelHighlights(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            id="btn-push-system-release"
            type="submit"
            className="btn-primary"
            disabled={effectiveOffline}
          >
            Send Update Notice
          </button>
        </div>
      </form>

      {/* Offline Policy Topic Packs */}
      <section
        id="admin-release-stream-card"
        className="admin-panel-card"
        aria-labelledby="admin-release-heading"
      >
        <div className="vault-section-header">
          <h3 id="admin-release-heading" className="vault-section-title">
            Offline Policy Packs ({shardCount} Topic Packs · {adminState.sections.length} Guides)
          </h3>
          <span className="status-chip instant">{totalOpfsMb} MB ON THIS DEVICE</span>
        </div>

        <p className="vault-desc">
          Select any topic pack below to push an update for that topic only — users won&apos;t have
          to re-download the other packs or their offline assistant.
        </p>

        <div className="shard-grid" aria-label="Publish topic pack update">
          {Array.from({ length: shardCount }, (_, idx) => {
            const rev = adminState.shardRevisions?.[idx] ?? 1;
            const manifestShard = updateManifest?.vault.shards?.[idx];
            const cat = adminState.categories[idx];
            const label = manifestShard?.shortLabel || cat?.shortLabel || `Pack ${idx + 1}`;
            const title = manifestShard?.title || cat?.label || `Topic Pack #${idx + 1}`;
            return (
              <button
                key={idx}
                id={`btn-bump-shard-${idx}`}
                type="button"
                className="shard-cell synced interactive"
                disabled={effectiveOffline}
                title={`Publish update for ${title}`}
                onClick={() => void onBumpShardRevision(idx)}
              >
                {label} · #{rev} ↑
              </button>
            );
          })}
        </div>

        <div className="admin-action-group" style={{ paddingTop: '4px' }}>
          <button
            type="button"
            className="btn-primary compact"
            disabled={isGemmaReady || isAiBusy || (effectiveOffline && !aiState.cachedInBrowser)}
            onClick={onActivateNeuralAi}
          >
            {isGemmaReady
              ? 'Offline Assistant Ready ✓'
              : isAiBusy
                ? `Downloading Assistant (${aiState.progressPct}%)...`
                : 'Download Offline Assistant'}
          </button>
          <button
            type="button"
            className="btn-secondary compact"
            disabled={effectiveOffline || vaultState.syncingMode !== 'idle'}
            onClick={onStartFastSync}
          >
            {vaultState.fastPackSynced ? 'Quick Index Saved ✓' : 'Save Quick Index'}
          </button>
          <button
            type="button"
            className="btn-secondary compact"
            disabled={
              effectiveOffline ||
              vaultState.syncingMode !== 'idle' ||
              vaultState.syncedShards.length >= shardCount
            }
            onClick={onStartFull200MbSync}
          >
            {vaultState.syncedShards.length >= shardCount
              ? `All ${shardCount} Topic Packs Saved ✓`
              : `Save All ${shardCount} Topic Packs`}
          </button>
        </div>

        {adminState.changelog && adminState.changelog.length > 0 && (
          <div className="sop-list" id="admin-changelog-stream" style={{ marginTop: '6px' }}>
            {adminState.changelog.slice(0, 10).map((c) => {
              const planeLabel =
                c.plane === 'system'
                  ? 'App'
                  : c.plane === 'kb'
                    ? 'Policies'
                    : c.plane === 'branding'
                      ? 'Appearance'
                      : c.plane === 'vault'
                        ? 'Offline Pack'
                        : 'Settings';
              return (
                <div key={c.id} className="opfs-record-item">
                  <div className="admin-kb-meta">
                    <span className="starter-program-tag">
                      {planeLabel} · #{c.revision}
                    </span>
                    <span className="starter-lang-tag">
                      {c.timestamp.slice(0, 19).replace('T', ' ')}Z
                    </span>
                  </div>
                  <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{c.title}</div>
                  <div style={{ fontSize: '0.77rem', color: 'var(--ink-muted)' }}>{c.summary}</div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
