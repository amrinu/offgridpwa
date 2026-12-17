/**
 * OffgridPWA Sign-In Gate (`SignInPage.tsx`).
 *
 * Uses MD3 Light/Dark design tokens (`tokens.css`) and cached organization branding.
 * Supports Google OAuth 2.0 as well as any generic OIDC identity provider dynamically.
 * Primary CTA is strictly an anchor navigation (`<a href="/api/auth/start">`), never a `<form>`,
 * so the production CSP `form-action 'self'` remains strictly enforced.
 */
import React, { useEffect, useState } from 'react';
import {
  applyBrandAndThemeToDocument,
  loadCachedBranding,
  loadSavedThemePreference,
  resolveEffectiveTheme,
  saveThemePreference,
} from '../lib/brandTheme';
import {
  buildSignInUrl,
  canAttemptSilentAutoSignIn,
  markSilentAutoSignInAttempt,
  type AuthPublicConfig,
} from '../auth/session';
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconLock,
  IconMoon,
  IconRefresh,
  IconSun,
} from './Icons';

export interface SignInPageProps {
  readonly config: AuthPublicConfig;
  readonly iapEmail?: string;
  readonly initialError?: string | null;
  readonly silentFailedCode?: string | null;
  readonly signedOut?: boolean;
  readonly returnPath?: string;
}

const ERROR_MESSAGES: Record<string, { title: string; detail: string }> = {
  invalid_state: {
    title: 'That sign-in attempt has expired',
    detail: 'It took too long or was already used. Please sign in again.',
  },
  hosted_domain_not_allowed: {
    title: 'This account cannot be used here',
    detail: 'Sign in with an account authorized by your organization.',
  },
  iap_identity_mismatch: {
    title: 'That is a different account',
    detail: 'Choose the same account you opened this application with.',
  },
  userinfo_identity_mismatch: {
    title: 'Could not verify your account details',
    detail: 'Please try signing in again with your authorized account.',
  },
  access_denied: {
    title: 'Sign-in was cancelled',
    detail: 'Continue with your authorized account whenever you are ready.',
  },
  email_not_verified: {
    title: 'Email address not verified',
    detail: 'Verify the email address on your account, then try again.',
  },
  token_exchange_failed: {
    title: 'Could not complete sign-in',
    detail: 'Your identity provider could not be reached, or sign-in was interrupted. Please try again.',
  },
  discovery_failed: {
    title: 'Identity provider unavailable',
    detail: 'Could not reach the configured OpenID Connect provider. Please try again shortly.',
  },
  cookie_too_large: {
    title: 'Could not keep you signed in',
    detail: 'Contact your administrator and report: cookie_too_large.',
  },
  invalid_cookie: {
    title: 'Please sign in again',
    detail: 'Your previous sign-in can no longer be used.',
  },
  expired: {
    title: 'Your sign-in has expired',
    detail: 'Sign in again to continue.',
  },
  oauth_not_configured: {
    title: 'Single sign-in is not yet configured',
    detail: 'Contact your administrator to finish configuring OAuth/OIDC credentials.',
  },
};

function describeError(code: string): { title: string; detail: string } {
  if (ERROR_MESSAGES[code]) return ERROR_MESSAGES[code]!;
  const reason = /^[a-z0-9_]{1,40}$/i.test(code)
    ? ` If this persists, tell your administrator: ${code}.`
    : '';
  return { title: 'Could not sign you in', detail: `Please try again.${reason}` };
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29A7.21 7.21 0 0 1 4.9 12c0-.79.14-1.56.38-2.29V6.62H1.29a12 12 0 0 0 0 10.76l3.99-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export const SignInPage: React.FC<SignInPageProps> = ({
  config,
  iapEmail,
  initialError,
  silentFailedCode,
  signedOut,
  returnPath = '/',
}) => {
  const [branding] = useState(() => loadCachedBranding());
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    resolveEffectiveTheme(loadSavedThemePreference() ?? branding.defaultTheme ?? 'light')
  );
  const [isNavigating, setIsNavigating] = useState(false);

  const blockingError = initialError && initialError !== 'expired' ? initialError : null;
  const shouldAutoSilent =
    config.oauthConfigured &&
    config.signin === 'auto' &&
    !blockingError &&
    !silentFailedCode &&
    !signedOut &&
    canAttemptSilentAutoSignIn();

  const [autoRedirecting] = useState<boolean>(shouldAutoSilent);

  useEffect(() => {
    applyBrandAndThemeToDocument(branding, resolvedTheme, false);
  }, [branding, resolvedTheme]);

  useEffect(() => {
    if (!autoRedirecting) return;
    markSilentAutoSignInAttempt();
    const silentUrl = buildSignInUrl({ returnPath, silent: true, mode: 'page' });
    window.location.assign(silentUrl);
  }, [autoRedirecting, returnPath]);

  const toggleTheme = () => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark';
    saveThemePreference(next);
    applyBrandAndThemeToDocument(branding, next, true);
    setResolvedTheme(next);
  };

  const signInHref = buildSignInUrl({ returnPath, silent: false, mode: 'page' });
  const errorInfo = initialError ? describeError(initialError) : null;
  const nonWildcardDomains = config.allowedDomains.filter((d) => d !== '*');
  const domainHint = nonWildcardDomains.length > 0 ? nonWildcardDomains.join(', ') : null;
  const providerName = config.providerName || 'Google';
  const isGoogle = config.isGoogleProvider !== false;
  const logoSrc = branding.logoDataUrl || '/icons/icon.svg';

  return (
    <div id="auth-signin-page" className="auth-shell">
      <header className="auth-topbar wco-drag-bar">
        <div className="auth-topbar-spacer" />
        <button
          id="btn-signin-theme-toggle"
          type="button"
          className="auth-theme-btn"
          onClick={toggleTheme}
          aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {resolvedTheme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
        </button>
      </header>

      <main className="auth-main">
        <section className="auth-card" aria-labelledby="auth-signin-heading">
          <div className="auth-card-brand">
            <img
              src={logoSrc}
              alt=""
              aria-hidden="true"
              className="auth-brand-emblem"
              width={48}
              height={48}
            />
            <span className="auth-brand-org">{branding.organizationName}</span>
            <h1 id="auth-signin-heading" className="auth-heading">
              {autoRedirecting ? 'Signing you in…' : `Sign in to ${branding.appName}`}
            </h1>
            <p className="auth-subtitle">
              {autoRedirecting
                ? `Confirming your authorized ${providerName} account.`
                : iapEmail
                  ? `Continue with your verified ${providerName} account to open your policy assistant and saved offline guides.`
                  : domainHint
                    ? `Sign in with your ${domainHint} account to access official policy guidance and offline guides.`
                    : `Sign in with your authorized ${providerName} account to access official policy guidance and offline guides.`}
            </p>
          </div>

          {signedOut && !errorInfo && (
            <div role="status" data-testid="auth-signed-out-banner" className="auth-banner success">
              <IconCheckCircle size={16} />
              <span>You have signed out.</span>
            </div>
          )}

          {silentFailedCode && !errorInfo && (
            <div
              role="status"
              data-testid="auth-signin-confirm-once"
              className="auth-banner neutral"
            >
              <IconRefresh size={15} />
              <span>
                {providerName} needs you to confirm this once. After that, signing in is automatic.
              </span>
            </div>
          )}

          {errorInfo && (
            <div role="alert" data-testid="auth-signin-error" className="auth-banner danger">
              <IconAlertTriangle size={16} />
              <div className="auth-banner-copy">
                <strong>{errorInfo.title}</strong>
                <span>{errorInfo.detail}</span>
              </div>
            </div>
          )}

          <div className="auth-cta-stack">
            {iapEmail && !autoRedirecting && (
              <div data-testid="auth-signin-account" className="auth-iap-hint">
                {iapEmail}
              </div>
            )}

            {autoRedirecting ? (
              <div role="status" aria-live="polite" className="auth-loading-btn">
                <span className="auth-spinner" aria-hidden="true" />
                <span>One moment…</span>
              </div>
            ) : (
              <a
                id="btn-google-signin"
                data-testid="btn-google-signin"
                href={signInHref}
                onClick={() => setIsNavigating(true)}
                className="auth-google-btn"
              >
                {isNavigating ? (
                  <>
                    <span className="auth-spinner on-primary" aria-hidden="true" />
                    <span>Redirecting to {providerName}…</span>
                  </>
                ) : (
                  <>
                    {isGoogle ? (
                      <span className="auth-google-mark-wrap">
                        <GoogleMark />
                      </span>
                    ) : (
                      <IconLock size={15} />
                    )}
                    <span>Continue with {providerName}</span>
                  </>
                )}
              </a>
            )}
          </div>

          <p className="auth-card-footnote">
            <IconLock size={13} />
            <span>
              Sign-in is required. Once signed in online, your profile stays ready for offline
              field work.
            </span>
          </p>
        </section>
      </main>

      <footer className="auth-page-footer">
        {branding.appName} · {branding.organizationName}
      </footer>
    </div>
  );
};
