import React, { useMemo, useState } from 'react';
import { DEFAULT_SHARD_COUNT } from '../storage/opfsVault';
import { filterThreadsByQuery } from '../storage/threadStore';
import type {
  AiModelState,
  BrandingConfig,
  ChatThread,
  OpfsVaultState,
  ThemeMode,
} from '../types';
import {
  IconChat,
  IconClose,
  IconDatabase,
  IconDownload,
  IconMonitor,
  IconMoon,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconShield,
  IconSun,
  IconTrash,
  IconZap,
} from './Icons';

interface ChatSidebarProps {
  branding: BrandingConfig;
  desktopOpen: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  threads: ChatThread[];
  activeThreadId: string;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onDeleteThread: (id: string) => void;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  totalShardCount?: number;
  effectiveOffline: boolean;
  isPreparingOffline: boolean;
  offlinePrepStatus: string | null;
  onPrepareOfflineAll: () => void;
  onActivateNeuralAi: () => void;
  onOpenVault: () => void;
  onOpenSettings: () => void;
  canAccessAdmin: boolean;
  onOpenAdmin: () => void;
  onOpenUpdates: () => void;
  appliedKbRevision: number;
  pendingUpdateCount: number;
  themePreference: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  canInstallApp: boolean;
  isStandalone: boolean;
  onInstallApp: () => void;
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({
  branding,
  desktopOpen,
  mobileOpen,
  onCloseMobile,
  threads,
  activeThreadId,
  onSelectThread,
  onNewThread,
  onDeleteThread,
  aiState,
  vaultState,
  totalShardCount = DEFAULT_SHARD_COUNT,
  effectiveOffline,
  isPreparingOffline,
  offlinePrepStatus,
  onPrepareOfflineAll,
  onActivateNeuralAi,
  onOpenVault,
  onOpenSettings,
  canAccessAdmin,
  onOpenAdmin,
  onOpenUpdates,
  appliedKbRevision,
  pendingUpdateCount,
  themePreference,
  onChangeTheme,
  canInstallApp,
  isStandalone,
  onInstallApp,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  const filteredThreads = useMemo(
    () => filterThreadsByQuery(threads, searchQuery),
    [threads, searchQuery]
  );

  const isGemmaReady = aiState.status === 'neural-ready';
  const isAiBusy = aiState.status === 'downloading' || aiState.status === 'initializing';
  const allShardsSaved = vaultState.syncedShards.length >= Math.max(1, totalShardCount);
  const totalOpfsBytes = vaultState.fastPackBytes + vaultState.totalSyncedShardBytes;
  const totalOpfsMBLabel = (totalOpfsBytes / 1_000_000).toFixed(1);

  const logoSrc = branding.logoDataUrl || '/icons/icon.svg';

  return (
    <>
      <div
        className={`sidebar-backdrop ${mobileOpen ? 'open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      <aside
        id="app-sidebar"
        className={`sidebar-rail ${!desktopOpen ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Conversation history and navigation"
      >
        <div className="sidebar-brand-row">
          <div className="sidebar-brand-identity">
            <img
              src={logoSrc}
              alt={`${branding.appName} emblem`}
              className="brand-emblem"
              width={30}
              height={30}
            />
            <div className="sidebar-brand-text">
              <span className="sidebar-brand-name">{branding.appName}</span>
              <span className="sidebar-brand-org">{branding.organizationName}</span>
            </div>
          </div>

          {mobileOpen && (
            <button
              type="button"
              className="icon-btn"
              onClick={onCloseMobile}
              aria-label="Close navigation drawer"
            >
              <IconClose size={16} />
            </button>
          )}
        </div>

        <button
          id="btn-new-chat"
          type="button"
          className="btn-new-chat-sidebar"
          onClick={() => {
            onNewThread();
            onCloseMobile();
          }}
        >
          <IconPlus size={15} />
          <span>New Chat</span>
          <span className="sidebar-shortcut-hint">⌘K</span>
        </button>

        <div className="sidebar-search-wrap">
          <span className="sidebar-search-icon">
            <IconSearch size={14} />
          </span>
          <input
            id="sidebar-thread-search"
            type="search"
            className="sidebar-search-input"
            placeholder="Search conversations..."
            aria-label="Search conversations"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="sidebar-threads-section">
          <div className="sidebar-section-label">Conversations ({filteredThreads.length})</div>
          <div className="sidebar-threads-list" id="sidebar-threads-list">
            {filteredThreads.length === 0 ? (
              <div className="sidebar-empty-hint">No matching conversations</div>
            ) : (
              filteredThreads.map((thread) => {
                const isActive = thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    className={`thread-row ${isActive ? 'active' : ''}`}
                    data-thread-id={thread.id}
                  >
                    <button
                      type="button"
                      className="thread-select-btn"
                      onClick={() => {
                        onSelectThread(thread.id);
                        onCloseMobile();
                      }}
                    >
                      <IconChat size={14} />
                      <span className="thread-title-text">{thread.title}</span>
                    </button>
                    {threads.length > 1 || thread.messages.length > 0 ? (
                      <button
                        id={`btn-delete-thread-${thread.id}`}
                        type="button"
                        className="thread-delete-btn"
                        aria-label={`Delete conversation ${thread.title}`}
                        title="Delete conversation"
                        onClick={() => onDeleteThread(thread.id)}
                      >
                        <IconTrash size={13} />
                      </button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="sidebar-dock">
          {/* Compact 1-Glance Offline Access Card */}
          <div className="offline-readiness-card" id="sidebar-offline-card">
            <div className="offline-card-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <IconDatabase size={14} />
                Offline Access
              </span>
              <span
                className={`status-chip ${
                  isGemmaReady && allShardsSaved
                    ? 'ready'
                    : isAiBusy || isPreparingOffline || vaultState.syncingMode !== 'idle'
                      ? 'busy'
                      : isGemmaReady
                        ? 'ready'
                        : 'instant'
                }`}
              >
                {isGemmaReady && allShardsSaved
                  ? 'READY'
                  : isPreparingOffline || vaultState.syncingMode !== 'idle'
                    ? 'SAVING'
                    : isAiBusy
                      ? `${aiState.progressPct}%`
                      : isGemmaReady
                        ? 'ALMOST READY'
                        : 'ONLINE ONLY'}
              </span>
            </div>

            <div className="offline-card-meta">
              <span>
                Assistant:{' '}
                {isGemmaReady
                  ? 'Ready'
                  : isAiBusy
                    ? 'Downloading...'
                    : aiState.resumeState?.hasPartialDownload
                      ? `Paused (${aiState.resumeState.completedShards}/${aiState.resumeState.totalShards})`
                      : 'Not saved'}
              </span>
              <span>Guides: {totalOpfsBytes > 0 ? `${totalOpfsMBLabel} MB` : 'Not saved'}</span>
            </div>

            {offlinePrepStatus && (
              <div className="offline-prep-note" id="sidebar-offline-prep-status">
                {offlinePrepStatus}
              </div>
            )}

            {(isAiBusy || isPreparingOffline || vaultState.syncingMode !== 'idle') && (
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    transform: `scaleX(${
                      (isAiBusy
                        ? aiState.progressPct
                        : vaultState.targetBytes > 0
                          ? Math.min(100, Math.round((vaultState.progressBytes / vaultState.targetBytes) * 100))
                          : 15) / 100
                    })`,
                  }}
                />
              </div>
            )}

            <div className="offline-card-actions">
              {!(isGemmaReady && allShardsSaved) && (
                <button
                  id="btn-prepare-offline-all"
                  type="button"
                  className="btn-primary compact"
                  style={{ flex: 1 }}
                  disabled={
                    isAiBusy ||
                    isPreparingOffline ||
                    vaultState.syncingMode !== 'idle' ||
                    (effectiveOffline && !aiState.cachedInBrowser)
                  }
                  onClick={onPrepareOfflineAll}
                  title="Download all policy topic packs and the offline assistant for use without internet"
                >
                  <IconZap size={12} />
                  <span>
                    {isPreparingOffline
                      ? 'Saving...'
                      : isAiBusy
                        ? `Saving ${aiState.progressPct}%`
                        : aiState.resumeState?.hasPartialDownload
                          ? 'Resume Setup'
                          : 'Set Up Offline'}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="btn-secondary compact"
                style={{
                  flex: isGemmaReady && allShardsSaved ? 1 : undefined,
                }}
                onClick={() => {
                  onOpenVault();
                  onCloseMobile();
                }}
                title="View and manage saved offline files"
              >
                {allShardsSaved && isGemmaReady ? 'Offline Files ✓' : 'Manage'}
              </button>
            </div>
          </div>

          {!isStandalone && canInstallApp && (
            <button
              id="btn-install-pwa"
              type="button"
              className="sidebar-utility-btn"
              onClick={() => {
                onInstallApp();
                onCloseMobile();
              }}
            >
              <IconDownload size={15} />
              <span>Install App</span>
            </button>
          )}

          <button
            id="btn-sidebar-updates"
            type="button"
            className={`sidebar-utility-btn ${pendingUpdateCount > 0 ? 'highlight' : ''}`}
            onClick={() => {
              onOpenUpdates();
              onCloseMobile();
            }}
            title={`Current policy revision #${appliedKbRevision}`}
          >
            <IconRefresh size={15} />
            <span>{pendingUpdateCount > 0 ? 'Update Ready' : 'Updates'}</span>
            {pendingUpdateCount > 0 && (
              <span className="sidebar-utility-pill">{pendingUpdateCount}</span>
            )}
          </button>

          <button
            id="btn-open-settings"
            type="button"
            className="sidebar-utility-btn"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
          >
            <IconSettings size={15} />
            <span>Settings</span>
          </button>

          {canAccessAdmin && (
            <button
              id="btn-open-admin"
              type="button"
              className="sidebar-utility-btn"
              onClick={() => {
                onOpenAdmin();
                onCloseMobile();
              }}
            >
              <IconShield size={15} />
              <span>Admin</span>
            </button>
          )}

          <div className="theme-segmented" role="group" aria-label="Color theme">
            <button
              id="btn-theme-light"
              type="button"
              className={`theme-seg-btn ${themePreference === 'light' ? 'active' : ''}`}
              aria-pressed={themePreference === 'light'}
              onClick={() => onChangeTheme('light')}
            >
              <IconSun size={13} />
              <span>Light</span>
            </button>
            <button
              id="btn-theme-dark"
              type="button"
              className={`theme-seg-btn ${themePreference === 'dark' ? 'active' : ''}`}
              aria-pressed={themePreference === 'dark'}
              onClick={() => onChangeTheme('dark')}
            >
              <IconMoon size={13} />
              <span>Dark</span>
            </button>
            <button
              id="btn-theme-system"
              type="button"
              className={`theme-seg-btn ${themePreference === 'system' ? 'active' : ''}`}
              aria-pressed={themePreference === 'system'}
              onClick={() => onChangeTheme('system')}
            >
              <IconMonitor size={13} />
              <span>Auto</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};
