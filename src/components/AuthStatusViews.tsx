/**
 * Auth status screens and non-destructive mid-session refresh modals for OffgridPWA:
 * - `AuthLoadingScreen`: minimal neutral spinner while checking session
 * - `OfflineAuthStatusView`: shown ONLY when unauthenticated/signed-out AND offline
 * - `IapExpiredStatusView`: startup Cloud IAP expiry recovery
 * - `RenewalTabView`: handles `/?auth_renew=ok|failed` in renewal tab + BroadcastChannel sync
 * - `IapRefreshModal`: non-destructive mid-session Cloud IAP 401 refresh modal
 *   (`/?gcp-iap-mode=DO_SESSION_REFRESH`, polls `/api/auth/config` under COOP `same-origin`)
 * - `SessionRenewalModal`: non-destructive mid-session OAuth renewal modal
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  applyBrandAndThemeToDocument,
  loadCachedBranding,
  loadSavedThemePreference,
} from '../lib/brandTheme';
import {
  broadcastAuthEvent,
  buildSignInUrl,
  fetchAuthConfig,
} from '../auth/session';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconRefresh,
  IconShield,
  IconWifiOff,
} from './Icons';

const IAP_POLL_INTERVAL_MS = 2_500;

function useAuthBranding() {
  const [branding] = useState(() => loadCachedBranding());
  useEffect(() => {
    const pref = loadSavedThemePreference() ?? branding.defaultTheme ?? 'light';
    applyBrandAndThemeToDocument(branding, pref, false);
  }, [branding]);
  return branding;
}

export const AuthLoadingScreen: React.FC = () => {
  const branding = useAuthBranding();
  return (
    <div id="auth-loading-screen" role="status" aria-live="polite" className="auth-shell auth-center-only">
      <div className="auth-loading-stack">
        <img
          src={branding.logoDataUrl || '/icons/icon.svg'}
          alt=""
          aria-hidden="true"
          className="auth-brand-emblem"
          width={44}
          height={44}
        />
        <span className="auth-spinner lg" aria-hidden="true" />
        <span className="sr-only">Checking sign-in status…</span>
      </div>
    </div>
  );
};

export const RenewalTabView: React.FC<{
  readonly status: 'ok' | 'failed';
}> = ({ status }) => {
  const branding = useAuthBranding();

  useEffect(() => {
    if (status === 'ok') {
      broadcastAuthEvent({ type: 'renewed', at: Date.now() });
      try {
        window.close();
      } catch {
        // Ignore if browser prevented programmatic close
      }
    }
  }, [status]);

  const ok = status === 'ok';
  return (
    <div id="auth-renewal-tab" className="auth-shell auth-center-only">
      <section className="auth-card auth-card-compact">
        <div className="auth-card-brand">
          <img
            src={branding.logoDataUrl || '/icons/icon.svg'}
            alt=""
            aria-hidden="true"
            className="auth-brand-emblem"
            width={44}
            height={44}
          />
          <div className={`auth-status-icon ${ok ? 'ok' : 'danger'}`}>
            {ok ? <IconCheckCircle size={24} /> : <IconAlertTriangle size={24} />}
          </div>
          <h1 className="auth-heading">{ok ? 'You are signed in again' : 'Please sign in again'}</h1>
          <p className="auth-subtitle">
            {ok
              ? 'You can close this tab and return to your active conversation.'
              : 'Your identity provider needs you to confirm before you can continue.'}
          </p>
        </div>
        {!ok && (
          <a href={buildSignInUrl({ mode: 'tab', silent: false })} className="auth-google-btn">
            <span>Sign in again</span>
          </a>
        )}
      </section>
    </div>
  );
};

const AuthStatusCard: React.FC<{
  readonly id: string;
  readonly icon: React.ReactNode;
  readonly tone?: 'neutral' | 'danger';
  readonly title: string;
  readonly message: string;
  readonly actionLabel: string;
  readonly onAction: () => void;
}> = ({ id, icon, tone = 'neutral', title, message, actionLabel, onAction }) => {
  const branding = useAuthBranding();
  return (
    <div id={id} className="auth-shell auth-center-only">
      <section className="auth-card auth-card-compact">
        <div className="auth-card-brand">
          <img
            src={branding.logoDataUrl || '/icons/icon.svg'}
            alt=""
            aria-hidden="true"
            className="auth-brand-emblem"
            width={44}
            height={44}
          />
          <div className={`auth-status-icon ${tone}`}>{icon}</div>
          <h1 className="auth-heading">{title}</h1>
          <p className="auth-subtitle">{message}</p>
        </div>
        <button
          id={`${id}-action`}
          type="button"
          className="auth-google-btn"
          onClick={onAction}
        >
          <IconRefresh size={15} />
          <span>{actionLabel}</span>
        </button>
      </section>
    </div>
  );
};

/** Shown when the user has NOT signed in yet (or explicitly signed out) and opens the app offline. */
export const OfflineAuthStatusView: React.FC<{ readonly onRetry: () => void }> = ({ onRetry }) => {
  const branding = useAuthBranding();
  return (
    <AuthStatusCard
      id="auth-offline-required"
      icon={<IconWifiOff size={24} />}
      tone="neutral"
      title="Sign-in required online"
      message={`Connect to the internet once to sign in. After signing in, ${branding.appName} stays ready for offline work.`}
      actionLabel="Try again"
      onAction={onRetry}
    />
  );
};

/** Shown at startup when the Cloud IAP session expired before the app loaded. */
export const IapExpiredStatusView: React.FC = () => {
  const branding = useAuthBranding();
  return (
    <AuthStatusCard
      id="auth-iap-expired"
      icon={<IconShield size={24} />}
      tone="danger"
      title="Your sign-in has expired"
      message={`Refresh your organization session to continue using ${branding.appName}.`}
      actionLabel="Sign in again"
      onAction={() => window.location.assign('/?gcp-iap-mode=DO_SESSION_REFRESH')}
    />
  );
};

/**
 * Non-destructive mid-session Cloud IAP expiry modal:
 * keeps the user's open conversation and drafts intact, opens `/?gcp-iap-mode=DO_SESSION_REFRESH`
 * in a new tab, and polls `/api/auth/config` (never relying on `popup.closed` under COOP `same-origin`).
 */
export const IapRefreshModal: React.FC<{
  readonly open: boolean;
  readonly onRefreshed: () => void;
  readonly onCancel: () => void;
}> = ({ open, onRefreshed, onCancel }) => {
  const [checking, setChecking] = useState(false);
  const [openedTab, setOpenedTab] = useState(false);

  useEffect(() => {
    if (!open) {
      setChecking(false);
      setOpenedTab(false);
      return;
    }
    let alive = true;
    const probe = async () => {
      if (!alive) return;
      const res = await fetchAuthConfig();
      if (!alive) return;
      if (res.ok) onRefreshed();
    };
    const intervalId = window.setInterval(() => {
      void probe();
    }, IAP_POLL_INTERVAL_MS);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') void probe();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      alive = false;
      window.clearInterval(intervalId);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [open, onRefreshed, onCancel]);

  if (!open) return null;

  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="iap-refresh-modal-title"
      data-testid="auth-iap-refresh-modal"
      className="auth-modal-backdrop"
      onClick={onCancel}
    >
      <div className="auth-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="auth-status-icon danger">
          <IconShield size={22} />
        </div>
        <h2 id="iap-refresh-modal-title" className="auth-modal-title">
          Your sign-in has expired
        </h2>
        <p className="auth-modal-body">
          Your open conversation and saved offline guides are safe. Sign in again in a new tab,
          then return here so the app continues automatically.
        </p>
        {openedTab && (
          <p className="auth-modal-waiting">Waiting for sign-in confirmation…</p>
        )}
        <div className="auth-modal-actions">
          <button type="button" className="btn-secondary compact" onClick={onCancel}>
            Dismiss
          </button>
          <button
            type="button"
            className="btn-secondary compact"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                const res = await fetchAuthConfig();
                if (res.ok) onRefreshed();
              } finally {
                setChecking(false);
              }
            }}
          >
            <IconRefresh size={13} />
            <span>Check again</span>
          </button>
          <button
            type="button"
            className="btn-primary compact"
            onClick={() => {
              setOpenedTab(true);
              window.open('/?gcp-iap-mode=DO_SESSION_REFRESH', '_blank');
            }}
          >
            Sign in again
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};

/** Non-destructive mid-session OAuth renewal modal (keeps active workspace intact). */
export const SessionRenewalModal: React.FC<{
  readonly open: boolean;
  readonly onCancel: () => void;
}> = ({ open, onCancel }) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;
  const modalNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-renewal-modal-title"
      data-testid="auth-session-renewal-modal"
      className="auth-modal-backdrop"
      onClick={onCancel}
    >
      <div className="auth-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="auth-status-icon danger">
          <IconAlertTriangle size={22} />
        </div>
        <h2 id="session-renewal-modal-title" className="auth-modal-title">
          Your sign-in session has expired
        </h2>
        <p className="auth-modal-body">
          Your open conversation is preserved. Sign in again in a new tab to resume online sync.
        </p>
        <div className="auth-modal-actions">
          <button type="button" className="btn-secondary compact" onClick={onCancel}>
            Dismiss
          </button>
          <button
            type="button"
            className="btn-primary compact"
            onClick={() =>
              window.open(buildSignInUrl({ mode: 'tab', silent: true }), '_blank')
            }
          >
            Sign in again
          </button>
        </div>
      </div>
    </div>
  );
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
