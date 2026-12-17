/**
 * Single-mode Sign-In bootstrap gate (`AuthGate.tsx`) for OffgridPWA.
 *
 * - Gates unauthenticated access behind `<SignInPage>` before `<App />` or the local AI Web Worker mount
 * - Supports Google OAuth 2.0, Generic OIDC, and optional Cloud IAP silent auto-login
 * - Offline PWA Continuity: preserves verified user profile (`name`, `email`, cached avatar) for
 *   offline reloads once signed in online, while keeping unauthenticated / signed-out browsers gated
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  cacheAvatarDataUrlForOffline,
  clearSilentAutoSignInMark,
  clearVerifiedOfflineProfile,
  consumeAuthQueryParams,
  fetchAuthConfig,
  fetchAuthSession,
  getAuthSnapshot,
  loadVerifiedOfflineProfile,
  registerSignOutHandler,
  saveVerifiedOfflineProfile,
  setAuthSnapshot,
  signOutAuth,
  subscribeAuthEvents,
  subscribeAuthHttpExpired,
  type AuthPublicConfig,
  type AuthSessionResponse,
} from '../auth/session';
import { useWindowControlsOverlay } from '../hooks/useWindowControlsOverlay';
import {
  AuthLoadingScreen,
  IapExpiredStatusView,
  IapRefreshModal,
  OfflineAuthStatusView,
  RenewalTabView,
  SessionRenewalModal,
} from './AuthStatusViews';
import { SignInPage } from './SignInPage';

type GateState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'offline_required' }
  | { readonly kind: 'iap_expired' }
  | {
      readonly kind: 'signed_out';
      readonly config: AuthPublicConfig;
      readonly session: AuthSessionResponse;
    }
  | {
      readonly kind: 'signed_in';
      readonly config: AuthPublicConfig;
      readonly session: AuthSessionResponse;
    };

export const AuthGate: React.FC<{ readonly children: React.ReactNode }> = ({ children }) => {
  useWindowControlsOverlay();

  const [initialParams] = useState(() => consumeAuthQueryParams());
  const [state, setState] = useState<GateState>({ kind: 'loading' });
  const [signedOutFlag, setSignedOutFlag] = useState<boolean>(initialParams.signedOut);
  const [iapRefreshOpen, setIapRefreshOpen] = useState(false);
  const [sessionRenewalOpen, setSessionRenewalOpen] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;
  const signedOutRef = useRef(signedOutFlag);
  signedOutRef.current = signedOutFlag;

  const tryOfflineContinuity = useCallback((): boolean => {
    if (signedOutRef.current) return false;
    const cached = loadVerifiedOfflineProfile();
    if (!cached) return false;
    const offlineConfig: AuthPublicConfig = {
      signInRequired: true,
      oauthConfigured: cached.oauthConfigured,
      iapActive: cached.iapActive,
      signin: cached.iapActive ? 'auto' : 'page',
      allowedDomains: ['*'],
      publicUrl: typeof window !== 'undefined' ? window.location.origin : '',
      sessionTtlHours: 12,
    };
    const offlineSession: AuthSessionResponse = {
      signedIn: true,
      authProvider: cached.user.authProvider,
      oauthConfigured: cached.oauthConfigured,
      iapActive: cached.iapActive,
      user: cached.user,
      offlineCached: true,
    };
    setAuthSnapshot(offlineConfig, offlineSession);
    setState({ kind: 'signed_in', config: offlineConfig, session: offlineSession });
    return true;
  }, []);

  const loadState = useCallback(
    async (silentRevalidate = false) => {
      if (!silentRevalidate) {
        setState({ kind: 'loading' });
      }
      const [cfgRes, sessRes] = await Promise.all([fetchAuthConfig(), fetchAuthSession()]);

      if (!cfgRes.ok) {
        if (cfgRes.kind === 'iap_expired') {
          if (silentRevalidate && stateRef.current.kind === 'signed_in') {
            setIapRefreshOpen(true);
            return;
          }
          setState({ kind: 'iap_expired' });
          return;
        }
        // Offline or unreachable
        if (silentRevalidate && stateRef.current.kind === 'signed_in') return;
        if (!tryOfflineContinuity()) {
          setAuthSnapshot(null, null);
          setState({ kind: 'offline_required' });
        }
        return;
      }

      if (!sessRes.ok) {
        if (sessRes.kind === 'iap_expired') {
          if (silentRevalidate && stateRef.current.kind === 'signed_in') {
            setIapRefreshOpen(true);
            return;
          }
          setState({ kind: 'iap_expired' });
          return;
        }
        if (silentRevalidate && stateRef.current.kind === 'signed_in') return;
        if (!tryOfflineContinuity()) {
          setAuthSnapshot(cfgRes.config, null);
          setState({ kind: 'offline_required' });
        }
        return;
      }

      if (sessRes.session.signedIn && sessRes.session.user) {
        clearSilentAutoSignInMark();
        setSignedOutFlag(false);
        saveVerifiedOfflineProfile({
          user: sessRes.session.user,
          oauthConfigured: cfgRes.config.oauthConfigured,
          iapActive: cfgRes.config.iapActive,
        });
        setAuthSnapshot(cfgRes.config, sessRes.session);
        setState({ kind: 'signed_in', config: cfgRes.config, session: sessRes.session });
        void cacheAvatarDataUrlForOffline(sessRes.session.user);
        return;
      }

      // Server explicitly confirmed the user is NOT signed in -> wipe any stale offline profile
      clearVerifiedOfflineProfile();
      // During background revalidation (e.g. reconnecting from offline field work), keep active chats
      // intact on normal cookie expiry by prompting non-destructive renewal; fail closed immediately
      // on identity mismatch or tampered cookies.
      if (
        silentRevalidate &&
        stateRef.current.kind === 'signed_in' &&
        cfgRes.config.oauthConfigured &&
        sessRes.session.reason !== 'iap_identity_mismatch' &&
        sessRes.session.reason !== 'invalid_cookie'
      ) {
        setSessionRenewalOpen(true);
        return;
      }
      setAuthSnapshot(cfgRes.config, sessRes.session);
      setState({ kind: 'signed_out', config: cfgRes.config, session: sessRes.session });
    },
    [tryOfflineContinuity]
  );

  useEffect(() => {
    if (initialParams.renewStatus) return;
    void loadState(false);
  }, [initialParams.renewStatus, loadState]);

  // Automatically revalidate session when connectivity returns after an offline boot
  useEffect(() => {
    const onOnline = () => {
      const cur = stateRef.current;
      if (cur.kind === 'offline_required') {
        void loadState(false);
      } else if (cur.kind === 'signed_in' && cur.session.offlineCached) {
        void loadState(true);
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [loadState]);

  // Listen for cross-tab signout & session renewal broadcasts
  useEffect(() => {
    return subscribeAuthEvents((ev) => {
      if (ev.type === 'signout') {
        clearVerifiedOfflineProfile();
        setIapRefreshOpen(false);
        setSessionRenewalOpen(false);
        setSignedOutFlag(true);
        void loadState(false);
      } else if (ev.type === 'renewed') {
        setSessionRenewalOpen(false);
        setIapRefreshOpen(false);
        void loadState(true);
      }
    });
  }, [loadState]);

  // Listen for mid-session 401/IAP expiry signals from API calls without unmounting open chats
  useEffect(() => {
    return subscribeAuthHttpExpired((kind) => {
      if (stateRef.current.kind !== 'signed_in') return;
      if (kind === 'iap') {
        setIapRefreshOpen(true);
      } else if (stateRef.current.config.oauthConfigured) {
        setSessionRenewalOpen(true);
      }
    });
  }, []);

  const handleSignOut = useCallback(async () => {
    const snap = getAuthSnapshot();
    const cur = stateRef.current;
    const csrf =
      snap.session?.csrfToken ?? (cur.kind === 'signed_in' ? cur.session.csrfToken : undefined);
    const oauthConfigured =
      snap.config?.oauthConfigured ??
      (cur.kind === 'signed_in' ? cur.config.oauthConfigured : false);
    const iapActive =
      snap.config?.iapActive ?? (cur.kind === 'signed_in' ? cur.config.iapActive : false);

    await signOutAuth(csrf);
    setSignedOutFlag(true);
    setAuthSnapshot(cur.kind === 'signed_in' ? cur.config : null, { signedIn: false });

    if (!oauthConfigured && iapActive) {
      // Cloud IAP-only fallback sign-out uses Google IAP's documented cookie-clear flow
      window.location.assign('/?gcp-iap-mode=CLEAR_LOGIN_COOKIE');
      return;
    }
    window.location.assign('/?signed_out=1');
  }, []);

  useEffect(() => {
    registerSignOutHandler(handleSignOut);
    return () => registerSignOutHandler(null);
  }, [handleSignOut]);

  if (initialParams.renewStatus) {
    return <RenewalTabView status={initialParams.renewStatus} />;
  }

  if (state.kind === 'loading') {
    return <AuthLoadingScreen />;
  }

  if (state.kind === 'offline_required') {
    return <OfflineAuthStatusView onRetry={() => void loadState(false)} />;
  }

  if (state.kind === 'iap_expired') {
    return <IapExpiredStatusView />;
  }

  if (state.kind === 'signed_out') {
    return (
      <SignInPage
        config={state.config}
        iapEmail={state.session.iapEmail}
        initialError={initialParams.authError ?? state.session.reason ?? null}
        silentFailedCode={initialParams.silentFailed}
        signedOut={signedOutFlag}
        returnPath={initialParams.cleanReturnPath}
      />
    );
  }

  return (
    <>
      {children}
      <IapRefreshModal
        open={iapRefreshOpen}
        onRefreshed={() => {
          setIapRefreshOpen(false);
          void loadState(true);
        }}
        onCancel={() => setIapRefreshOpen(false)}
      />
      <SessionRenewalModal
        open={sessionRenewalOpen}
        onCancel={() => setSessionRenewalOpen(false)}
      />
    </>
  );
};
