import React, { useEffect, useState } from 'react';
import type { PolicyDraftInput } from '../lib/documentParser';
import type {
  AdminConsoleState,
  AdminGovernanceConfig,
  AiModelState,
  BrandingConfig,
  GuardrailMode,
  OpfsVaultState,
  PwaUpdateManifest,
  ReleaseBumpType,
  RoutingMode,
  ThemeMode,
  TopicCategory,
} from '../types';
import { AccountMenu } from './AccountMenu';
import { AdminAccessTab } from './AdminAccessTab';
import { AdminAnalyticsTab } from './AdminAnalyticsTab';
import { AdminBrandingTab } from './AdminBrandingTab';
import {
  AdminGovernanceTab,
  AdminVaultAndAuthTab,
} from './AdminGovernanceAndAuthTabs';
import { AdminKbTab } from './AdminKbTab';
import {
  IconArrowLeft,
  IconBarChart,
  IconDatabase,
  IconLayers,
  IconMonitor,
  IconMoon,
  IconPalette,
  IconShield,
  IconSun,
  IconUsers,
} from './Icons';

interface AdminConsoleProps {
  adminState: AdminConsoleState;
  updateManifest: PwaUpdateManifest | null;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  effectiveOffline: boolean;
  pendingTelemetryCount: number;
  onSyncTelemetryNow: () => Promise<void>;
  swUpdateWaiting?: boolean;
  onApplyAppUpdate?: () => void;
  themePreference: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  onNavigateToChat: () => void;
  onCreateSection: (draft: PolicyDraftInput) => Promise<void>;
  onUpdateSection: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteSection: (id: string) => Promise<void>;
  onSaveCategories: (categories: TopicCategory[]) => Promise<void>;
  onResetKb: () => Promise<void>;
  onSaveGovernance: (patch: Partial<AdminGovernanceConfig>) => Promise<void>;
  onSaveBranding: (patch: Partial<BrandingConfig>) => Promise<void>;
  onResetBranding: () => Promise<void>;
  onExportBackup: () => Promise<void>;
  onImportBackup: (payload: Record<string, unknown>) => Promise<void>;
  onOpenPolicyPreview: (sectionId: string) => void;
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
}

type AdminWorkspaceTab = 'kb' | 'branding' | 'ai' | 'releases' | 'analytics' | 'access';

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  adminState,
  updateManifest,
  aiState,
  vaultState,
  effectiveOffline,
  pendingTelemetryCount,
  onSyncTelemetryNow,
  swUpdateWaiting,
  onApplyAppUpdate,
  themePreference,
  onChangeTheme,
  onNavigateToChat,
  onCreateSection,
  onUpdateSection,
  onDeleteSection,
  onSaveCategories,
  onResetKb,
  onSaveGovernance,
  onSaveBranding,
  onResetBranding,
  onExportBackup,
  onImportBackup,
  onOpenPolicyPreview,
  onActivateNeuralAi,
  onStartFastSync,
  onStartFull200MbSync,
  onBumpShardRevision,
  onPublishSystemRelease,
}) => {
  const [activeTab, setActiveTab] = useState<AdminWorkspaceTab>('kb');
  const scrollStageRef = React.useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (scrollStageRef.current) {
      scrollStageRef.current.scrollTop = 0;
    }
  }, [activeTab]);
  const [toast, setToast] = useState<string | null>(null);
  const [activeAdminCount, setActiveAdminCount] = useState<number | undefined>(
    adminState.auth.activeAdminCount
  );

  useEffect(() => {
    if (typeof adminState.auth.activeAdminCount === 'number') {
      setActiveAdminCount(adminState.auth.activeAdminCount);
    }
  }, [adminState.auth.activeAdminCount]);

  const currentRole = adminState.auth.role;
  const isSuperAdmin = currentRole === 'super_admin';
  const canEditKb = currentRole === 'super_admin' || currentRole === 'editor';
  const roleBadgeLabel =
    adminState.auth.authMode === 'bypass-prepared'
      ? 'OPEN ACCESS'
      : currentRole === 'super_admin'
        ? 'SUPER ADMIN'
        : currentRole === 'editor'
          ? 'POLICY EDITOR'
          : 'AUDITOR';

  const [govRouting, setGovRouting] = useState<RoutingMode>(
    adminState.config.defaultRoutingMode
  );
  const [govGuardrail, setGovGuardrail] = useState<GuardrailMode>(
    adminState.config.guardrailMode
  );
  const [govTokenCap, setGovTokenCap] = useState<number>(adminState.config.offTopicTokenCap);
  const [govBanner, setGovBanner] = useState<string>(adminState.config.organizationBanner);
  const [govPersonaNote, setGovPersonaNote] = useState<string>(
    adminState.config.customPersonaNote || ''
  );
  const govDirtyRef = React.useRef<boolean>(false);
  const lastGovUpdatedAtRef = React.useRef<string>(adminState.config.updatedAt);

  useEffect(() => {
    if (adminState.config.updatedAt === lastGovUpdatedAtRef.current) return;
    if (govDirtyRef.current) return;
    lastGovUpdatedAtRef.current = adminState.config.updatedAt;
    setGovRouting(adminState.config.defaultRoutingMode);
    setGovGuardrail(adminState.config.guardrailMode);
    setGovTokenCap(adminState.config.offTopicTokenCap);
    setGovBanner(adminState.config.organizationBanner);
    setGovPersonaNote(adminState.config.customPersonaNote || '');
  }, [adminState.config]);

  const showNotice = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  };

  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Action could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveGov = async (e: React.FormEvent) => {
    e.preventDefault();
    await withBusy(async () => {
      await onSaveGovernance({
        defaultRoutingMode: govRouting,
        guardrailMode: govGuardrail,
        offTopicTokenCap: govTokenCap,
        organizationBanner: govBanner,
        customPersonaNote: govPersonaNote,
      });
      govDirtyRef.current = false;
      showNotice('Saved assistant rules and off-topic settings.');
    });
  };

  const totalOpfsMb = (
    (vaultState.fastPackBytes + vaultState.totalSyncedShardBytes) /
    1_000_000
  ).toFixed(1);
  const isGemmaReady = aiState.status === 'neural-ready';
  const logoSrc = adminState.branding.logoDataUrl || '/icons/icon.svg';

  const tabMeta: Record<AdminWorkspaceTab, { title: string; subtitle: string }> = {
    kb: {
      title: 'Policy Library',
      subtitle:
        'Upload PDFs, images, or Markdown policies, organize topic categories, and manage active vs. superseded guides',
    },
    branding: {
      title: 'App Appearance & Branding',
      subtitle: 'Customize the app name, logo, colors, banner notice, and starter questions live',
    },
    ai: {
      title: 'Assistant Rules & Access',
      subtitle: 'Control AI provider routing, off-topic guardrails, and administrator access roles',
    },
    releases: {
      title: 'App Updates & Offline Packs',
      subtitle: 'Send live update notices to users and refresh individual offline topic packs',
    },
    analytics: {
      title: 'Usage & Feedback',
      subtitle:
        'Inspect user questions, full model answers, response times, and reported issues',
    },
    access: {
      title: 'Users & Roles',
      subtitle:
        'Manage who can open the Admin console, assign roles, and review recent admin activity',
    },
  };

  return (
    <div className="admin-outer-shell" id="admin-console-root">
      {/* Layer 0: Clean Executive Left Navigation Rail */}
      <aside className="admin-sidebar" aria-label="Admin Studio Navigation">
        <div className="admin-sidebar-brand">
          <img
            src={logoSrc}
            alt={`${adminState.branding.appName} emblem`}
            className="brand-emblem"
            width={30}
            height={30}
          />
          <div className="admin-sidebar-titles">
            <h1>{adminState.branding.appName} Admin</h1>
            <span className="admin-route-tag">
              v{updateManifest?.shell.appVersion || '1.0.0'}
            </span>
          </div>
          <button
            type="button"
            className="admin-mobile-theme-btn"
            aria-label={`Switch theme (current: ${themePreference})`}
            title={`Theme: ${themePreference} (click to switch)`}
            onClick={() =>
              onChangeTheme(
                themePreference === 'light'
                  ? 'dark'
                  : themePreference === 'dark'
                    ? 'system'
                    : 'light'
              )
            }
          >
            {themePreference === 'dark' ? (
              <IconMoon size={16} />
            ) : themePreference === 'system' ? (
              <IconMonitor size={16} />
            ) : (
              <IconSun size={16} />
            )}
          </button>
        </div>

        <nav className="admin-nav-list" role="tablist" aria-label="Admin workspaces">
          <button
            id="admin-tab-kb"
            type="button"
            role="tab"
            aria-selected={activeTab === 'kb'}
            className={`admin-nav-btn ${activeTab === 'kb' ? 'active' : ''}`}
            onClick={() => setActiveTab('kb')}
          >
            <IconDatabase size={16} />
            <span>Policy Library</span>
            <span className="admin-nav-count">{adminState.sections.length}</span>
          </button>

          <button
            id="admin-tab-branding"
            type="button"
            role="tab"
            aria-selected={activeTab === 'branding'}
            className={`admin-nav-btn ${activeTab === 'branding' ? 'active' : ''}`}
            onClick={() => setActiveTab('branding')}
          >
            <IconPalette size={16} />
            <span>Branding</span>
          </button>

          <button
            id="admin-tab-ai"
            type="button"
            role="tab"
            aria-selected={activeTab === 'ai'}
            className={`admin-nav-btn ${activeTab === 'ai' ? 'active' : ''}`}
            onClick={() => setActiveTab('ai')}
          >
            <IconShield size={16} />
            <span>Rules &amp; Access</span>
          </button>

          <button
            id="admin-tab-releases"
            type="button"
            role="tab"
            aria-selected={activeTab === 'releases'}
            className={`admin-nav-btn ${activeTab === 'releases' ? 'active' : ''}`}
            onClick={() => setActiveTab('releases')}
          >
            <IconLayers size={16} />
            <span>Updates &amp; Packs</span>
          </button>

          <button
            id="admin-tab-analytics"
            type="button"
            role="tab"
            aria-selected={activeTab === 'analytics'}
            className={`admin-nav-btn ${activeTab === 'analytics' ? 'active' : ''}`}
            onClick={() => setActiveTab('analytics')}
          >
            <IconBarChart size={16} />
            <span>Usage &amp; Feedback</span>
          </button>

          <button
            id="admin-tab-access"
            type="button"
            role="tab"
            aria-selected={activeTab === 'access'}
            className={`admin-nav-btn ${activeTab === 'access' ? 'active' : ''}`}
            onClick={() => setActiveTab('access')}
          >
            <IconUsers size={16} />
            <span>Users &amp; Roles</span>
            {typeof activeAdminCount === 'number' && (
              <span className="admin-nav-count">{activeAdminCount}</span>
            )}
          </button>
        </nav>

        <div className="admin-sidebar-footer">
          <div className="theme-segmented" role="group" aria-label="Admin theme">
            <button
              type="button"
              className={`theme-seg-btn ${themePreference === 'light' ? 'active' : ''}`}
              onClick={() => onChangeTheme('light')}
            >
              <IconSun size={13} />
              <span>Light</span>
            </button>
            <button
              type="button"
              className={`theme-seg-btn ${themePreference === 'dark' ? 'active' : ''}`}
              onClick={() => onChangeTheme('dark')}
            >
              <IconMoon size={13} />
              <span>Dark</span>
            </button>
            <button
              type="button"
              className={`theme-seg-btn ${themePreference === 'system' ? 'active' : ''}`}
              onClick={() => onChangeTheme('system')}
            >
              <IconMonitor size={13} />
              <span>Auto</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Layer 1: Workspace Column (Flush WCO Titlebar Strip + Rounded Inset Admin Stage) */}
      <div className="admin-workspace-column">
        <header className="admin-stage-topbar wco-drag-bar" role="banner">
          <div className="admin-stage-heading">
            <div className="admin-stage-heading-copy">
              <h2>{tabMeta[activeTab].title}</h2>
              <span className="setting-hint">{tabMeta[activeTab].subtitle}</span>
            </div>
          </div>

          <div className="admin-header-actions">
            <span
              id="admin-auth-status-badge"
              data-auth-mode={adminState.auth.authMode}
              data-admin-role={adminState.auth.role}
              className="status-chip ready"
              title={
                adminState.auth.authMode === 'bypass-prepared'
                  ? 'Open preview access for local testing'
                  : `Signed in as ${adminState.auth.operatorEmail || 'admin'} (${roleBadgeLabel})`
              }
            >
              {roleBadgeLabel}
            </span>

            {swUpdateWaiting && onApplyAppUpdate && (
              <button
                id="btn-admin-apply-update"
                type="button"
                className="btn-secondary compact"
                title="A newer version of the application is ready. Click to reload with the update."
                onClick={onApplyAppUpdate}
              >
                <span>Update Ready</span>
              </button>
            )}

            <button
              id="btn-back-to-chat"
              type="button"
              className="btn-primary compact"
              onClick={onNavigateToChat}
            >
              <IconArrowLeft size={14} />
              <span>Back to Chat</span>
            </button>

            <AccountMenu idSuffix="admin" offline={effectiveOffline} />
          </div>
        </header>

        <div className="admin-stage">
          <main className="admin-scroll-stage" ref={scrollStageRef}>
          <div className="admin-container">
            {toast && (
              <div id="admin-toast-banner" className="admin-toast" role="status">
                <span>{toast}</span>
                <button
                  type="button"
                  className="btn-secondary compact"
                  onClick={() => setToast(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            {((activeTab === 'kb' && !canEditKb) ||
              ((activeTab === 'branding' || activeTab === 'ai' || activeTab === 'releases') &&
                !isSuperAdmin)) && (
              <div className="admin-readonly-banner" role="note">
                <IconShield size={15} />
                <span>
                  Read-only view for <strong>{roleBadgeLabel}</strong>. Ask a Super Admin to make
                  changes in this section.
                </span>
              </div>
            )}

            {/* Live KPI Overview Strip (scoped to Knowledge Base to avoid stacking 8 KPI tiles on Field Analytics) */}
            {activeTab === 'kb' && (
              <section
                className="admin-kpi-grid"
                id="admin-kpi-strip"
                aria-label="Governance KPI Summary"
              >
                <div className="admin-kpi-card">
                  <span className="admin-kpi-label">Active Policy Guides</span>
                  <span className="admin-kpi-value" id="admin-kpi-active-count">
                    {adminState.stats.enabledSections} / {adminState.stats.totalSections}
                  </span>
                  <div className="admin-kpi-meta-row">
                    <span>{adminState.stats.supersededSections ?? 0} replaced</span>
                    <span className="admin-kpi-meta-sep" aria-hidden="true" />
                    <span>{adminState.stats.customSections} custom</span>
                    <span className="admin-kpi-meta-sep" aria-hidden="true" />
                    <span>v#{adminState.kbRevision ?? 1}</span>
                  </div>
                </div>

                <div className="admin-kpi-card">
                  <span className="admin-kpi-label">App Identity</span>
                  <span className="admin-kpi-value" style={{ fontSize: '1rem' }}>
                    {adminState.branding.appName}
                  </span>
                  <div className="admin-kpi-meta-row">
                    <span>Color {adminState.branding.primaryColor}</span>
                    <span className="admin-kpi-meta-sep" aria-hidden="true" />
                    <span>#{adminState.branding.revision}</span>
                  </div>
                </div>

                <div className="admin-kpi-card">
                  <span className="admin-kpi-label">Off-Topic Reply Limit</span>
                  <span className="admin-kpi-value">≤ {adminState.config.offTopicTokenCap}</span>
                  <span className="admin-kpi-sub">
                    {effectiveOffline ? 'Offline mode' : 'Online + Offline'}
                  </span>
                </div>

                <div className="admin-kpi-card">
                  <span className="admin-kpi-label">Saved on This Device</span>
                  <span className="admin-kpi-value">{totalOpfsMb} MB</span>
                  <span className="admin-kpi-sub">
                    {isGemmaReady ? 'Offline assistant ready' : 'Not downloaded'}
                  </span>
                </div>
              </section>
            )}

            {activeTab === 'kb' && (
              <AdminKbTab
                adminState={adminState}
                effectiveOffline={effectiveOffline}
                busy={busy || !canEditKb}
                canEditKb={canEditKb}
                canDestructiveReset={isSuperAdmin}
                onCreateSection={(d) => withBusy(() => onCreateSection(d))}
                onUpdateSection={(id, p) => withBusy(() => onUpdateSection(id, p))}
                onDeleteSection={(id) => withBusy(() => onDeleteSection(id))}
                onSaveCategories={(cats) =>
                  withBusy(async () => {
                    await onSaveCategories(cats);
                    showNotice(`Saved ${cats.length} topic categories.`);
                  })
                }
                onResetKb={() =>
                  withBusy(async () => {
                    await onResetKb();
                    showNotice('Restored starter policy library and default branding.');
                  })
                }
                onExportBackup={onExportBackup}
                onImportBackup={(payload) => withBusy(() => onImportBackup(payload))}
                onOpenPolicyPreview={onOpenPolicyPreview}
                onNotify={showNotice}
              />
            )}

            {activeTab === 'branding' && (
              <AdminBrandingTab
                branding={adminState.branding}
                categories={adminState.categories}
                busy={busy || !isSuperAdmin}
                onSaveBranding={(patch) =>
                  withBusy(async () => {
                    await onSaveBranding(patch);
                    showNotice('Branding saved and updated live for all connected users.');
                  })
                }
                onResetBranding={() =>
                  withBusy(async () => {
                    await onResetBranding();
                    showNotice('Restored default application appearance.');
                  })
                }
              />
            )}

            {activeTab === 'ai' && (
              <AdminGovernanceTab
                adminState={adminState}
                aiState={aiState}
                govRouting={govRouting}
                govGuardrail={govGuardrail}
                govTokenCap={govTokenCap}
                govBanner={govBanner}
                govPersonaNote={govPersonaNote}
                busy={busy || !isSuperAdmin}
                onChangeRouting={(v) => {
                  govDirtyRef.current = true;
                  setGovRouting(v);
                }}
                onChangeGuardrail={(v) => {
                  govDirtyRef.current = true;
                  setGovGuardrail(v);
                }}
                onChangeTokenCap={(v) => {
                  govDirtyRef.current = true;
                  setGovTokenCap(v);
                }}
                onChangeBanner={(v) => {
                  govDirtyRef.current = true;
                  setGovBanner(v);
                }}
                onChangePersonaNote={(v) => {
                  govDirtyRef.current = true;
                  setGovPersonaNote(v);
                }}
                onSubmit={handleSaveGov}
                onOpenAccessTab={() => setActiveTab('access')}
              />
            )}

            {activeTab === 'releases' && (
              <AdminVaultAndAuthTab
                adminState={adminState}
                updateManifest={updateManifest}
                aiState={aiState}
                vaultState={vaultState}
                effectiveOffline={effectiveOffline || !isSuperAdmin}
                totalOpfsMb={totalOpfsMb}
                onActivateNeuralAi={onActivateNeuralAi}
                onStartFastSync={onStartFastSync}
                onStartFull200MbSync={onStartFull200MbSync}
                onBumpShardRevision={(sid) =>
                  withBusy(async () => {
                    await onBumpShardRevision(sid);
                    showNotice(
                      `Published update for offline Topic Pack #${sid + 1}; devices will download only this pack.`
                    );
                  })
                }
                onPublishSystemRelease={(rel) =>
                  withBusy(async () => {
                    await onPublishSystemRelease(rel);
                    showNotice('Sent app update notice to all connected users.');
                  })
                }
              />
            )}

            {activeTab === 'analytics' && (
              <AdminAnalyticsTab
                currentRole={currentRole}
                categories={adminState.categories}
                effectiveOffline={effectiveOffline}
                pendingLocalOutboxCount={pendingTelemetryCount}
                onSyncLocalOutbox={onSyncTelemetryNow}
                onNotify={showNotice}
              />
            )}

            {activeTab === 'access' && (
              <AdminAccessTab
                adminState={adminState}
                effectiveOffline={effectiveOffline}
                onNotify={showNotice}
                onAdminCountChange={setActiveAdminCount}
              />
            )}
          </div>
        </main>
        </div>
      </div>
    </div>
  );
};
