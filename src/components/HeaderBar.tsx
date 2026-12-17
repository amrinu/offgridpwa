import React from 'react';
import type { AiModelState, BrandingConfig, RoutingMode } from '../types';
import { AccountMenu } from './AccountMenu';
import { IconRefresh, IconSidebar, IconWifi, IconWifiOff } from './Icons';

interface HeaderBarProps {
  branding: BrandingConfig;
  activeThreadTitle: string;
  hasMessages: boolean;
  onToggleSidebar: () => void;
  browserOnline: boolean;
  simulatedOffGrid: boolean;
  onToggleSimulatedOffGrid: () => void;
  aiState: AiModelState;
  routingMode: RoutingMode;
  onOpenUpdates: () => void;
  pendingUpdateCount: number;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  branding,
  activeThreadTitle,
  hasMessages,
  onToggleSidebar,
  browserOnline,
  simulatedOffGrid,
  onToggleSimulatedOffGrid,
  aiState,
  routingMode,
  onOpenUpdates,
  pendingUpdateCount,
}) => {
  const effectiveOffline = !browserOnline || simulatedOffGrid;
  const gemmaReady = aiState.status === 'neural-ready';

  const pillLabel = effectiveOffline
    ? !browserOnline
      ? 'Offline'
      : 'Offline preview'
    : routingMode === 'local-only'
      ? 'Device only'
      : gemmaReady
        ? 'Online · Offline ready'
        : 'Online';

  const connectionMode = !browserOnline
    ? 'offline-browser'
    : simulatedOffGrid
      ? 'offline-preview'
      : routingMode === 'local-only'
        ? 'device-only'
        : 'online';

  return (
    <header className="stage-topbar wco-drag-bar" role="banner">
      <div className="topbar-left">
        <div className="topbar-brand-slot">
          <img
            src={branding.logoDataUrl || '/icons/icon.svg'}
            alt=""
            aria-hidden="true"
            className="topbar-brand-emblem"
            width={22}
            height={22}
          />
          <h1 className="topbar-brand-heading">{branding.appName}</h1>
        </div>

        <button
          id="btn-toggle-sidebar"
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          aria-label="Toggle conversations sidebar"
          title="Toggle sidebar"
        >
          <IconSidebar size={18} />
        </button>

        {hasMessages && (
          <div className="topbar-thread-group">
            <span className="topbar-thread-sep" aria-hidden="true">
              /
            </span>
            <span className="topbar-thread-title" title={activeThreadTitle}>
              {activeThreadTitle}
            </span>
          </div>
        )}
      </div>

      <div className="topbar-right">
        {/* Single Unified Connection Status Pill (1-click offline preview toggle) */}
        <button
          id="network-status-badge"
          type="button"
          className={`engine-switcher-pill ${effectiveOffline ? 'offgrid' : 'online'}`}
          data-connection-mode={connectionMode}
          data-offline-ready={gemmaReady ? 'true' : 'false'}
          onClick={onToggleSimulatedOffGrid}
          disabled={!browserOnline}
          aria-live="polite"
          title={
            !browserOnline
              ? 'You are offline. Answers run directly on this device.'
              : simulatedOffGrid
                ? 'Click to switch back to online mode'
                : 'Click to preview offline mode'
          }
        >
          <span className="status-dot" aria-hidden="true" />
          {effectiveOffline ? <IconWifiOff size={13} /> : <IconWifi size={13} />}
          <span>{pillLabel}</span>
        </button>

        {/* Conditional Update Ready button — shown ONLY when an update is pending */}
        {pendingUpdateCount > 0 && (
          <button
            id="btn-open-update-center"
            type="button"
            className="topbar-update-btn"
            onClick={onOpenUpdates}
            title="New update available"
          >
            <IconRefresh size={13} />
            <span>Update Ready ({pendingUpdateCount})</span>
          </button>
        )}

        <AccountMenu offline={effectiveOffline} />
      </div>
    </header>
  );
};
