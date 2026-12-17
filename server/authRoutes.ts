/**
 * Pluggable Authentication routes & session guard for OffgridPWA:
 *   GET  /api/auth/config
 *   GET  /api/auth/session
 *   GET  /api/auth/start
 *   GET  /api/auth/callback
 *   POST /api/auth/logout
 *   GET  /api/auth/avatar
 *
 * Works cleanly across all three deployment auth modes:
 * - `AUTH_MODE=local` (zero-config local/dev)
 * - `AUTH_MODE=oauth` (standalone Google OAuth 2.0 or any Generic OIDC provider)
 * - `AUTH_MODE=iap`   (Google Cloud IAP ES256 JWT + optional seamless Layer-2 OIDC bridge)
 */
import crypto from 'node:crypto';
import type http from 'node:http';
import type { AuthProviderKind, AuthUserProfile } from '../src/types';
import type { AuthResult, IapAuthConfig } from './iapAuth';
import {
  MAX_COOKIE_BYTES,
  appendSetCookie,
  deriveAuthSubkeys,
  deriveCsrfToken,
  parseCookieHeader,
  resolveMasterAuthSecret,
  sanitizeReturnPath,
  sealOAuthStateCookieValue,
  sealSessionCookieValue,
  serializeCookie,
  sessionCookieName,
  stateCookieName,
  timingSafeStringEqual,
  unsealOAuthStateCookieValue,
  unsealSessionCookieValue,
  verifyCsrfToken,
  type AuthSubkeys,
  type SessionCookiePayload,
} from './authCookie';
import { createLogger } from './logger';
import {
  AvatarPhotoCache,
  avatarVersionToken,
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  fallbackDisplayName,
  fetchOidcUserInfo,
  generateOAuthState,
  generateOidcNonce,
  generatePkcePair,
  generateSessionId,
  isOAuthPrincipalAllowed,
  resolveOAuthConfig,
  resolveOidcEndpoints,
  verifyOidcIdTokenClaims,
  type OAuthEndpointsOverride,
  type OidcAuthConfig,
} from './oidcAuth';
import { SlidingWindowRateLimiter } from './rateLimiter';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const READ_LIMIT_PER_MIN = 120;
const AUTH_LIMIT_PER_MIN = 30;
const MAX_USED_STATES = 8_192;

export interface ResolvedAuthSession {
  readonly authenticated: boolean;
  readonly provider: AuthProviderKind | null;
  readonly oauthConfigured: boolean;
  readonly iapActive: boolean;
  readonly user?: AuthUserProfile;
  readonly photoToken?: string;
  readonly photoPath?: string;
  readonly expiresAt?: number;
  readonly csrfToken?: string;
  readonly reason?: string;
  readonly shouldClearCookie?: boolean;
  readonly iapEmail?: string;
  readonly iapDomain?: string;
}

export interface AuthController {
  readonly oauthConfig: OidcAuthConfig | null;
  readonly isHttps: boolean;
  resolveSession: (req: http.IncomingMessage, iapAuth: AuthResult) => ResolvedAuthSession;
  clearSessionCookie: (res: http.ServerResponse) => void;
  handleAuthRoute: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL,
    method: string,
    iapAuth: AuthResult
  ) => Promise<boolean>;
}

/** Tracks recently consumed OAuth state tokens so concurrent/history replays fail closed. */
class UsedStateTracker {
  private readonly seen = new Map<string, number>();

  hasOrMark(state: string, nowMs: number, ttlMs: number): boolean {
    for (const [k, exp] of this.seen) {
      if (exp <= nowMs) this.seen.delete(k);
      else break;
    }
    if (this.seen.has(state)) return true;
    if (this.seen.size >= MAX_USED_STATES) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.seen.set(state, nowMs + ttlMs);
    return false;
  }
}

function isTrustedProxyEnv(env: NodeJS.ProcessEnv, iapConfig: IapAuthConfig): boolean {
  return (
    env.TRUST_PROXY === 'true' ||
    env.TRUST_PROXY === '1' ||
    Boolean(env.K_SERVICE) ||
    iapConfig.authMode === 'iap'
  );
}

function sanitizeErrorCode(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  return /^[a-z0-9_.-]{1,64}$/i.test(trimmed) ? trimmed : fallback;
}

function normalizedHostForCompare(
  rawHost: string | string[] | undefined,
  isHttps: boolean
): string {
  const first = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  if (!first) return '';
  const lower = first.trim().toLowerCase().replace(/\.$/, '');
  if (isHttps && lower.endsWith(':443')) return lower.slice(0, -4);
  if (!isHttps && lower.endsWith(':80')) return lower.slice(0, -3);
  return lower;
}

const SAFE_HOST_RE = /^[a-z0-9.\-:\[\]]+$/i;

function resolveRequestOrigin(
  req: http.IncomingMessage,
  oauthConfig: OidcAuthConfig | null,
  trustProxy = false
): string {
  if (oauthConfig?.publicUrl) return oauthConfig.publicUrl;
  const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  const trimmedHost = (rawHost || '').trim();
  const host = trimmedHost && SAFE_HOST_RE.test(trimmedHost) ? trimmedHost : '127.0.0.1:8080';
  let proto = 'http';
  if (trustProxy) {
    const xfProtoRaw = req.headers['x-forwarded-proto'];
    const xfProto = Array.isArray(xfProtoRaw) ? xfProtoRaw[0] : xfProtoRaw;
    if (xfProto?.split(',').pop()?.trim().toLowerCase() === 'https') {
      proto = 'https';
    }
  }
  return `${proto}://${host}`;
}

function isRequestIapActive(iapAuth: AuthResult, iapConfig: IapAuthConfig): boolean {
  if (!iapAuth.authorized) return false;
  if (iapAuth.iapVerified && iapAuth.authSource === 'iap-jwt+header') return true;
  return (
    iapConfig.authMode === 'iap' &&
    !iapConfig.requireJwtInIapMode &&
    iapAuth.authSource === 'iap-header'
  );
}

function sendAuthJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  method = 'GET'
): void {
  const payload = JSON.stringify(body);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(payload)));
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = status;
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

function sendRedirect(res: http.ServerResponse, location: string): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', location);
  res.statusCode = 302;
  res.end();
}

function resolveClientKey(
  req: http.IncomingMessage,
  iapAuth: AuthResult,
  iapConfig: IapAuthConfig,
  trustProxy: boolean
): string {
  if (isRequestIapActive(iapAuth, iapConfig) && (iapAuth.sub || iapAuth.email)) {
    return `iap:${iapAuth.sub || iapAuth.email}`;
  }
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : xff;
    if (raw) {
      const parts = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 0) return `ip:${parts[parts.length - 1]}`;
    }
  }
  return `ip:${req.socket?.remoteAddress || 'unknown'}`;
}

export function createAuthController(params: {
  env: NodeJS.ProcessEnv;
  iapConfig: IapAuthConfig;
  oauthEndpoints?: OAuthEndpointsOverride;
}): AuthController {
  const { env, iapConfig, oauthEndpoints } = params;
  const trustProxy = isTrustedProxyEnv(env, iapConfig);
  const log = createLogger('auth', env);
  const oauthConfig = resolveOAuthConfig(env, iapConfig, oauthEndpoints);
  const isProd = env.NODE_ENV === 'production';
  const masterSecret = resolveMasterAuthSecret(
    env,
    Boolean(oauthConfig && isProd && !oauthEndpoints)
  );
  const subkeys: AuthSubkeys = deriveAuthSubkeys(masterSecret);
  const isHttps = oauthConfig ? oauthConfig.isHttps : isProd && iapConfig.authMode === 'iap';

  const sessName = sessionCookieName(isHttps);
  const stName = stateCookieName(isHttps);
  const usedStates = new UsedStateTracker();
  const readLimiter = new SlidingWindowRateLimiter({ windowMs: 60_000, maxBuckets: 16_384 });
  const authLimiter = new SlidingWindowRateLimiter({ windowMs: 60_000, maxBuckets: 16_384 });
  const photoCache = new AvatarPhotoCache(oauthConfig?.endpoints.avatarOrigin || '');

  const clearSessionCookie = (res: http.ServerResponse) => {
    appendSetCookie(
      res,
      serializeCookie(sessName, '', {
        httpOnly: true,
        secure: isHttps,
        sameSite: 'Lax',
        maxAgeSeconds: 0,
        clear: true,
      })
    );
  };

  const clearStateCookie = (res: http.ServerResponse) => {
    appendSetCookie(
      res,
      serializeCookie(stName, '', {
        httpOnly: true,
        secure: isHttps,
        sameSite: 'Lax',
        maxAgeSeconds: 0,
        clear: true,
      })
    );
  };

  const readValidOAuthCookie = (
    req: http.IncomingMessage,
    nowMs: number
  ): {
    session: SessionCookiePayload | null;
    hadCookie: boolean;
    invalidReason?: 'invalid_cookie' | 'expired';
  } => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const raw = cookies[sessName];
    if (!raw) return { session: null, hadCookie: false };
    const unsealed = unsealSessionCookieValue(raw, subkeys);
    if (!unsealed) return { session: null, hadCookie: true, invalidReason: 'invalid_cookie' };
    if (unsealed.exp <= nowMs) return { session: null, hadCookie: true, invalidReason: 'expired' };
    if (
      oauthConfig &&
      !isOAuthPrincipalAllowed(
        unsealed.email,
        unsealed.hd,
        oauthConfig.allowedDomains,
        oauthConfig.allowedEmails,
        oauthConfig.isGoogleProvider
      )
    ) {
      return { session: null, hadCookie: true, invalidReason: 'invalid_cookie' };
    }
    return { session: unsealed, hadCookie: true };
  };

  const resolveSession = (
    req: http.IncomingMessage,
    iapAuth: AuthResult
  ): ResolvedAuthSession => {
    const nowMs = Date.now();
    const iapActive = isRequestIapActive(iapAuth, iapConfig);
    const iapEmail = iapActive && iapAuth.email ? iapAuth.email.toLowerCase() : undefined;
    const iapSub = iapActive && iapAuth.sub ? iapAuth.sub : undefined;
    const iapDomain =
      iapActive && iapAuth.hd
        ? iapAuth.hd.toLowerCase()
        : iapEmail?.includes('@')
          ? iapEmail.split('@')[1]
          : undefined;

    // Case 1: OAuth 2.0 / OIDC is configured -> strictly require valid sealed session cookie
    if (oauthConfig) {
      const { session, hadCookie, invalidReason } = readValidOAuthCookie(req, nowMs);
      if (!session) {
        return {
          authenticated: false,
          provider: null,
          oauthConfigured: true,
          iapActive,
          reason: invalidReason,
          shouldClearCookie: hadCookie,
          ...(iapEmail ? { iapEmail } : {}),
          ...(iapDomain ? { iapDomain } : {}),
        };
      }

      // Behind Cloud IAP, enforce strict 1:1 sub + email identity binding on every request
      if (iapActive && iapEmail) {
        const emailMatches = session.email.toLowerCase() === iapEmail;
        const subMatches = !iapSub || session.sub === iapSub;
        if (!emailMatches || !subMatches) {
          log.warn('session_rejected', {
            reason: 'iap_identity_mismatch',
            iapSubMatch: subMatches,
            iapEmailMatch: emailMatches,
          });
          return {
            authenticated: false,
            provider: null,
            oauthConfigured: true,
            iapActive,
            reason: 'iap_identity_mismatch',
            shouldClearCookie: true,
            iapEmail,
            ...(iapDomain ? { iapDomain } : {}),
          };
        }
      }

      const photoToken = session.pic ? avatarVersionToken(session.pic) : undefined;
      const user: AuthUserProfile = {
        sub: session.sub,
        email: session.email,
        name: session.name,
        ...(session.givenName ? { givenName: session.givenName } : {}),
        hd: session.hd,
        ...(photoToken ? { avatarUrl: `/api/auth/avatar?v=${photoToken}` } : {}),
        authProvider: session.provider,
      };
      return {
        authenticated: true,
        provider: session.provider,
        oauthConfigured: true,
        iapActive,
        user,
        photoToken,
        photoPath: session.pic,
        expiresAt: session.exp,
        csrfToken: deriveCsrfToken(subkeys, session.sid),
        ...(iapEmail ? { iapEmail } : {}),
        ...(iapDomain ? { iapDomain } : {}),
      };
    }

    // Case 2: Cloud IAP is active without Layer-2 OAuth -> seamless IAP session
    if (iapActive && iapEmail) {
      const iapSid = crypto
        .createHash('sha256')
        .update(`iap-sid:${iapSub || iapEmail}`)
        .digest('hex')
        .slice(0, 32);
      const displayName = iapAuth.name || fallbackDisplayName(iapEmail);
      const hd = iapDomain || iapEmail.split('@')[1] || 'local';
      return {
        authenticated: true,
        provider: 'cloud-iap',
        oauthConfigured: false,
        iapActive: true,
        user: {
          sub: iapSub || `iap:${iapEmail}`,
          email: iapEmail,
          name: displayName,
          givenName: displayName.split(/\s+/)[0],
          hd,
          authProvider: 'cloud-iap',
        },
        expiresAt: nowMs + 12 * 3600_000,
        csrfToken: deriveCsrfToken(subkeys, iapSid),
        iapEmail,
        iapDomain: hd,
      };
    }

    // Case 3: Local dev mode without OAuth credentials
    if (iapAuth.authorized && iapAuth.authSource === 'local-dev' && iapAuth.email) {
      const localEmail = iapAuth.email.toLowerCase();
      const displayName = fallbackDisplayName(localEmail);
      const hd = localEmail.split('@')[1] || 'localhost';
      return {
        authenticated: true,
        provider: 'local-dev',
        oauthConfigured: false,
        iapActive: false,
        user: {
          sub: `local:${localEmail}`,
          email: localEmail,
          name: displayName,
          givenName: displayName.split(/\s+/)[0],
          hd,
          authProvider: 'local-dev',
        },
        expiresAt: nowMs + 12 * 3600_000,
        csrfToken: deriveCsrfToken(subkeys, `local:${localEmail}`),
      };
    }

    return {
      authenticated: false,
      provider: null,
      oauthConfigured: false,
      iapActive,
      reason: 'unauthenticated',
    };
  };

  const handleAuthRoute = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL,
    method: string,
    iapAuth: AuthResult
  ): Promise<boolean> => {
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith('/api/auth/')) return false;

    res.setHeader('Cache-Control', 'no-store');
    const nowMs = Date.now();
    const bucketKey = resolveClientKey(req, iapAuth, iapConfig, trustProxy);
    const isInteractiveAuth =
      pathname === '/api/auth/start' ||
      pathname === '/api/auth/callback' ||
      pathname === '/api/auth/logout';
    const rateRes = isInteractiveAuth
      ? authLimiter.consume(bucketKey, AUTH_LIMIT_PER_MIN, nowMs)
      : readLimiter.consume(bucketKey, READ_LIMIT_PER_MIN, nowMs);
    if (!rateRes.allowed) {
      res.setHeader('Retry-After', String(rateRes.retryAfterSec));
      sendAuthJson(res, 429, { error: 'Too Many Requests' }, method);
      return true;
    }

    // GET /api/auth/config
    if (pathname === '/api/auth/config') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      const iapActive = isRequestIapActive(iapAuth, iapConfig);
      sendAuthJson(
        res,
        200,
        {
          signInRequired: true,
          oauthConfigured: Boolean(oauthConfig),
          providerName: oauthConfig?.providerName ?? 'Google',
          isGoogleProvider: oauthConfig?.isGoogleProvider ?? true,
          iapActive,
          signin: oauthConfig ? oauthConfig.signin : iapActive ? 'auto' : 'page',
          allowedDomains: oauthConfig
            ? [...oauthConfig.allowedDomains]
            : [...(iapConfig.allowedDomains ?? ['*'])],
          publicUrl: oauthConfig?.publicUrl ?? resolveRequestOrigin(req, null, trustProxy),
          sessionTtlHours: oauthConfig?.sessionTtlHours ?? 12,
        },
        method
      );
      return true;
    }

    // GET /api/auth/session
    if (pathname === '/api/auth/session') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      const resolved = resolveSession(req, iapAuth);
      if (!resolved.authenticated || !resolved.user) {
        if (resolved.shouldClearCookie) clearSessionCookie(res);
        sendAuthJson(
          res,
          200,
          {
            signedIn: false,
            oauthConfigured: resolved.oauthConfigured,
            iapActive: resolved.iapActive,
            ...(resolved.reason ? { reason: resolved.reason } : {}),
            ...(resolved.iapEmail ? { iapEmail: resolved.iapEmail } : {}),
            ...(resolved.iapDomain ? { iapDomain: resolved.iapDomain } : {}),
          },
          method
        );
        return true;
      }

      sendAuthJson(
        res,
        200,
        {
          signedIn: true,
          authProvider: resolved.provider,
          oauthConfigured: resolved.oauthConfigured,
          iapActive: resolved.iapActive,
          user: {
            sub: resolved.user.sub,
            name: resolved.user.name,
            ...(resolved.user.givenName ? { givenName: resolved.user.givenName } : {}),
            email: resolved.user.email,
            hd: resolved.user.hd,
            authProvider: resolved.user.authProvider,
            ...(resolved.photoToken ? { photo: resolved.photoToken } : {}),
          },
          expiresAt: resolved.expiresAt,
          csrfToken: resolved.csrfToken,
          ...(resolved.iapEmail ? { iapEmail: resolved.iapEmail } : {}),
          ...(resolved.iapDomain ? { iapDomain: resolved.iapDomain } : {}),
        },
        method
      );
      return true;
    }

    // GET /api/auth/start
    if (pathname === '/api/auth/start') {
      if (method !== 'GET') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      if (!oauthConfig) {
        sendAuthJson(res, 503, { error: 'oauth_not_configured' }, method);
        return true;
      }

      const returnPath = sanitizeReturnPath(parsedUrl.searchParams.get('return'));
      const mode: 'page' | 'tab' = parsedUrl.searchParams.get('mode') === 'tab' ? 'tab' : 'page';
      const silent =
        parsedUrl.searchParams.get('silent') === '1' ||
        parsedUrl.searchParams.get('silent') === 'true';

      if (oauthConfig.publicUrl && oauthConfig.publicHost) {
        const reqHost = normalizedHostForCompare(req.headers.host, oauthConfig.isHttps);
        if (reqHost && reqHost !== oauthConfig.publicHost) {
          const canon = new URL('/api/auth/start', oauthConfig.publicUrl);
          if (returnPath !== '/') canon.searchParams.set('return', returnPath);
          if (mode === 'tab') canon.searchParams.set('mode', 'tab');
          if (silent) canon.searchParams.set('silent', '1');
          sendRedirect(res, canon.toString());
          return true;
        }
      }

      let endpoints;
      try {
        endpoints = await resolveOidcEndpoints(oauthConfig);
      } catch (err) {
        log.error('oidc_discovery_failed', { error: err });
        sendRedirect(res, '/?auth_error=discovery_failed');
        return true;
      }

      const publicOrigin = resolveRequestOrigin(req, oauthConfig, trustProxy);
      const state = generateOAuthState();
      const nonce = generateOidcNonce();
      const pkce = generatePkcePair();
      const stateSealed = sealOAuthStateCookieValue(
        {
          v: 1,
          state,
          verifier: pkce.verifier,
          nonce,
          returnPath,
          mode,
          silent,
          exp: nowMs + OAUTH_STATE_TTL_MS,
        },
        subkeys
      );

      appendSetCookie(
        res,
        serializeCookie(stName, stateSealed, {
          httpOnly: true,
          secure: isHttps,
          sameSite: 'Lax',
          maxAgeSeconds: Math.floor(OAUTH_STATE_TTL_MS / 1000),
        })
      );

      const iapActive = isRequestIapActive(iapAuth, iapConfig);
      const authUrl = buildAuthorizationUrl({
        config: oauthConfig,
        endpoints,
        publicOrigin,
        state,
        nonce,
        codeChallenge: pkce.challenge,
        silent,
        loginHint: iapActive && iapAuth.email ? iapAuth.email : undefined,
      });
      sendRedirect(res, authUrl);
      return true;
    }

    // GET /api/auth/callback
    if (pathname === '/api/auth/callback') {
      if (method !== 'GET') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      clearStateCookie(res);

      if (!oauthConfig) {
        sendRedirect(res, '/?auth_error=oauth_not_configured');
        return true;
      }

      const cookies = parseCookieHeader(req.headers.cookie);
      const rawStateCookie = cookies[stName];
      const statePayload = rawStateCookie
        ? unsealOAuthStateCookieValue(rawStateCookie, subkeys)
        : null;
      const queryState = parsedUrl.searchParams.get('state') || '';

      const failRedirect = (code: string, mode: 'page' | 'tab' = 'page', silent = false) => {
        if (mode === 'tab') {
          sendRedirect(res, `/?auth_renew=failed&auth_error=${encodeURIComponent(code)}`);
          return true;
        }
        const param = silent ? 'auth_silent_failed' : 'auth_error';
        sendRedirect(res, `/?${param}=${encodeURIComponent(code)}`);
        return true;
      };

      if (
        !statePayload ||
        statePayload.exp <= nowMs ||
        !queryState ||
        !timingSafeStringEqual(statePayload.state, queryState) ||
        usedStates.hasOrMark(queryState, nowMs, OAUTH_STATE_TTL_MS)
      ) {
        log.warn('callback_rejected', { reason: 'invalid_or_replayed_state' });
        return failRedirect('invalid_state', statePayload?.mode ?? 'page', false);
      }

      const queryError = parsedUrl.searchParams.get('error');
      if (queryError) {
        const oauthErr = sanitizeErrorCode(queryError, 'oauth_error');
        log.warn('oauth_error', {
          mode: statePayload.mode,
          silent: statePayload.silent,
          errorCode: oauthErr,
        });
        return failRedirect(oauthErr, statePayload.mode, statePayload.silent);
      }

      const code = (parsedUrl.searchParams.get('code') || '').trim();
      if (!code) {
        log.warn('callback_rejected', { reason: 'missing_code' });
        return failRedirect('missing_code', statePayload.mode, statePayload.silent);
      }

      let endpoints;
      try {
        endpoints = await resolveOidcEndpoints(oauthConfig);
      } catch (err) {
        log.error('oidc_discovery_failed', { error: err });
        return failRedirect('discovery_failed', statePayload.mode, statePayload.silent);
      }

      const publicOrigin = resolveRequestOrigin(req, oauthConfig, trustProxy);
      const exchange = await exchangeAuthorizationCode({
        code,
        codeVerifier: statePayload.verifier,
        publicOrigin,
        config: oauthConfig,
        endpoints,
      });
      if (!exchange.ok) {
        log.warn('token_exchange_failed', { errorCode: exchange.error, status: exchange.status });
        return failRedirect('token_exchange_failed', statePayload.mode, statePayload.silent);
      }

      const idCheck = verifyOidcIdTokenClaims(exchange.data.id_token, {
        expectedClientId: oauthConfig.clientId,
        expectedNonce: statePayload.nonce,
        validIssuers: endpoints.validIssuers,
        allowedDomains: oauthConfig.allowedDomains,
        allowedEmails: oauthConfig.allowedEmails,
        requireGoogleHdClaim: oauthConfig.isGoogleProvider,
        allowUnverifiedEmail: oauthConfig.allowUnverifiedEmail,
        avatarOrigin: endpoints.avatarOrigin,
        nowMs,
      });
      if (!idCheck.ok) {
        log.warn('id_token_rejected', { reason: idCheck.reason });
        return failRedirect(idCheck.reason, statePayload.mode, false);
      }

      const userInfo = await fetchOidcUserInfo(
        exchange.data.access_token,
        endpoints.userInfoUrl,
        endpoints.avatarOrigin
      );
      if (userInfo) {
        if (userInfo.sub && userInfo.sub !== idCheck.claims.sub) {
          log.warn('callback_rejected', { reason: 'userinfo_sub_mismatch' });
          return failRedirect('userinfo_identity_mismatch', statePayload.mode, false);
        }
        if (userInfo.email && userInfo.email !== idCheck.claims.email) {
          log.warn('callback_rejected', { reason: 'userinfo_email_mismatch' });
          return failRedirect('userinfo_identity_mismatch', statePayload.mode, false);
        }
        if (userInfo.emailVerified === false && !oauthConfig.allowUnverifiedEmail) {
          log.warn('callback_rejected', { reason: 'email_not_verified' });
          return failRedirect('email_not_verified', statePayload.mode, false);
        }
        if (
          userInfo.hd &&
          !isOAuthPrincipalAllowed(
            idCheck.claims.email,
            userInfo.hd,
            oauthConfig.allowedDomains,
            oauthConfig.allowedEmails,
            oauthConfig.isGoogleProvider
          )
        ) {
          log.warn('callback_rejected', { reason: 'userinfo_hosted_domain_not_allowed' });
          return failRedirect('hosted_domain_not_allowed', statePayload.mode, false);
        }
      }

      const resolvedEmail = idCheck.claims.email;
      const resolvedName = userInfo?.name || idCheck.claims.name;
      const resolvedGivenName = userInfo?.givenName || idCheck.claims.givenName;
      const resolvedHd = idCheck.claims.hd || userInfo?.hd || resolvedEmail.split('@')[1]!;
      const resolvedPhotoPath = userInfo?.photoPath || idCheck.claims.photoPath;

      const iapActive = isRequestIapActive(iapAuth, iapConfig);
      const iapSub = iapActive && iapAuth.sub ? iapAuth.sub : undefined;
      let iapSubMatch = 'na';
      let iapEmailMatch = 'na';
      if (iapActive && iapAuth.email) {
        const subOk = !iapSub || iapSub === idCheck.claims.sub;
        const emailOk = iapAuth.email.toLowerCase() === resolvedEmail;
        iapSubMatch = String(subOk);
        iapEmailMatch = String(emailOk);
        if (!subOk || !emailOk) {
          clearSessionCookie(res);
          log.warn('callback_rejected', {
            reason: 'iap_identity_mismatch',
            iapSubMatch: subOk,
            iapEmailMatch: emailOk,
          });
          return failRedirect('iap_identity_mismatch', statePayload.mode, false);
        }
      }

      const sid = generateSessionId();
      const maxSessionMs = oauthConfig.sessionTtlHours * 3600_000;
      const cookieMaxAgeSec = Math.floor(maxSessionMs / 1000);
      const sessionProvider: 'google-oauth' | 'oidc' = oauthConfig.isGoogleProvider
        ? 'google-oauth'
        : 'oidc';
      const sessionPayload: SessionCookiePayload = {
        v: 1,
        sid,
        sub: idCheck.claims.sub,
        email: resolvedEmail,
        name: resolvedName,
        ...(resolvedGivenName ? { givenName: resolvedGivenName } : {}),
        hd: resolvedHd,
        ...(resolvedPhotoPath ? { pic: resolvedPhotoPath } : {}),
        provider: sessionProvider,
        ...(iapSub ? { iapSub } : {}),
        iat: nowMs,
        exp: nowMs + maxSessionMs,
      };

      const sealCookie = (payload: SessionCookiePayload) =>
        serializeCookie(sessName, sealSessionCookieValue(payload, subkeys), {
          httpOnly: true,
          secure: isHttps,
          sameSite: 'Lax',
          maxAgeSeconds: cookieMaxAgeSec,
        });

      let cookieHeader = sealCookie(sessionPayload);
      let hasPhoto = Boolean(sessionPayload.pic);
      if (hasPhoto && Buffer.byteLength(cookieHeader, 'utf8') > MAX_COOKIE_BYTES) {
        const { pic: _drop, ...withoutPhoto } = sessionPayload;
        cookieHeader = sealCookie(withoutPhoto);
        hasPhoto = false;
      }
      const cookieBytes = Buffer.byteLength(cookieHeader, 'utf8');
      if (cookieBytes > MAX_COOKIE_BYTES) {
        log.error('callback_rejected', { reason: 'cookie_too_large', bytes: cookieBytes });
        return failRedirect('cookie_too_large', statePayload.mode, false);
      }

      appendSetCookie(res, cookieHeader);
      log.info('signin_ok', {
        provider: sessionProvider,
        mode: statePayload.mode,
        silent: statePayload.silent,
        cookieBytes,
        iapActive,
        iapSubMatch,
        iapEmailMatch,
        userInfoEnriched: Boolean(userInfo),
        hasPhoto,
      });

      if (statePayload.mode === 'tab') {
        sendRedirect(res, '/?auth_renew=ok');
        return true;
      }
      sendRedirect(res, statePayload.returnPath);
      return true;
    }

    // POST /api/auth/logout
    if (pathname === '/api/auth/logout') {
      if (method !== 'POST') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      const expectedOrigin = resolveRequestOrigin(req, oauthConfig, trustProxy);
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      if (!origin || origin !== expectedOrigin) {
        sendAuthJson(res, 403, { error: 'Forbidden origin' }, method);
        return true;
      }
      const resolved = resolveSession(req, iapAuth);
      if (resolved.authenticated) {
        const providedCsrf =
          typeof req.headers['x-offgridpwa-csrf'] === 'string'
            ? req.headers['x-offgridpwa-csrf']
            : '';
        const expectedCsrf = resolved.csrfToken || '';
        if (
          !providedCsrf ||
          !expectedCsrf ||
          !timingSafeStringEqual(expectedCsrf, providedCsrf.trim())
        ) {
          const { session } = readValidOAuthCookie(req, nowMs);
          if (!session || !verifyCsrfToken(subkeys, session.sid, providedCsrf)) {
            sendAuthJson(res, 403, { error: 'Invalid CSRF token' }, method);
            return true;
          }
        }
      }
      clearSessionCookie(res);
      log.info('logout_ok');
      sendAuthJson(res, 200, { ok: true }, method);
      return true;
    }

    // GET /api/auth/avatar
    if (pathname === '/api/auth/avatar') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendAuthJson(res, 405, { error: 'Method Not Allowed' }, method);
        return true;
      }
      res.setHeader('Cache-Control', 'private, no-store');
      const resolved = resolveSession(req, iapAuth);
      if (!resolved.authenticated) {
        if (resolved.shouldClearCookie) clearSessionCookie(res);
        sendAuthJson(res, 401, { error: resolved.reason || 'unauthenticated' }, method);
        return true;
      }
      const photo = resolved.photoPath ? await photoCache.get(resolved.photoPath, nowMs) : null;
      if (!photo) {
        sendAuthJson(res, 404, { error: 'no_photo' }, method);
        return true;
      }
      res.setHeader('Content-Type', photo.type);
      res.setHeader('Content-Length', String(photo.bytes.byteLength));
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.statusCode = 200;
      if (method === 'HEAD') {
        res.end();
        return true;
      }
      res.end(photo.bytes);
      return true;
    }

    sendAuthJson(res, 404, { error: 'Auth route not found' }, method);
    return true;
  };

  return {
    oauthConfig,
    isHttps,
    resolveSession,
    clearSessionCookie,
    handleAuthRoute,
  };
}
