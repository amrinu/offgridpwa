/**
 * First-party OAuth 2.0 / Generic OIDC confidential client & same-origin avatar proxy
 * for OffgridPWA (zero third-party auth SDKs).
 *
 * Works seamlessly with:
 * - Google OAuth 2.0 / Workspace OIDC (`GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_OAUTH_CLIENT_SECRET`)
 * - Any standard OpenID Connect provider (Okta, Microsoft Entra ID, Keycloak, Auth0, Authentik,
 *   Zitadel, etc.) via `OIDC_ISSUER` discovery or explicit `OIDC_AUTH_URL` / `OIDC_TOKEN_URL` / `OIDC_USERINFO_URL`.
 *
 * Implements:
 * - Authorization Code flow with PKCE (S256), 192-bit state, and 128-bit OIDC nonce
 * - Minimal identity scopes (`openid email profile`)
 * - ID token claim verification (`aud`, `iss`, `exp`, `iat`, `nonce`, `email_verified`, domain/email allowlist)
 * - OIDC UserInfo lookup for verified `name`, `given_name`, `email`, `picture`, and `hd`
 * - Same-origin profile photo proxy (fixed origin allowlist, magic-byte sniffing, 160 KB cap, LRU cache)
 */
import crypto from 'node:crypto';
import type { IapAuthConfig } from './iapAuth';
import { timingSafeStringEqual } from './authCookie';

export const DEFAULT_GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const DEFAULT_GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const DEFAULT_GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const DEFAULT_GOOGLE_AVATAR_ORIGIN = 'https://lh3.googleusercontent.com';

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const CLOCK_SKEW_SECONDS = 60;
const DISCOVERY_TIMEOUT_MS = 5_000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const TOKEN_FETCH_TIMEOUT_MS = 10_000;
const USERINFO_FETCH_TIMEOUT_MS = 4_500;
const PHOTO_SIZE_DIRECTIVE = '=s128-c';
const MAX_PHOTO_URL_CHARS = 512;
const MAX_PHOTO_PATH_CHARS = 240;
const MAX_PHOTO_BYTES = 160 * 1024;
const PHOTO_FETCH_TIMEOUT_MS = 4_000;
const PHOTO_TTL_MS = 60 * 60 * 1000;
const PHOTO_MISS_TTL_MS = 5 * 60 * 1000;
const MAX_CACHED_PHOTOS = 128;
const MAX_OIDC_JSON_BYTES = 64 * 1024;

const DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export type SignInBehavior = 'auto' | 'page';

/**
 * Test-only endpoints override (passed solely via programmatic `AppServerOptions`, never env vars).
 */
export interface OAuthEndpointsOverride {
  readonly issuer?: string;
  readonly authUrl?: string;
  readonly tokenUrl?: string;
  readonly userInfoUrl?: string;
  readonly avatarOrigin?: string;
}

export interface ResolvedOidcEndpoints {
  readonly issuer: string;
  readonly validIssuers: readonly string[];
  readonly authUrl: string;
  readonly tokenUrl: string;
  readonly userInfoUrl?: string;
  readonly avatarOrigin?: string;
}

export interface OidcAuthConfig {
  readonly publicUrl: string | null;
  readonly publicHost: string | null;
  readonly isHttps: boolean;
  readonly isLocalhost: boolean;
  readonly isProd: boolean;
  readonly hasEndpointsOverride: boolean;
  readonly isGoogleProvider: boolean;
  readonly providerName: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly issuerUrl: string | null;
  readonly allowedDomains: readonly string[];
  readonly allowedEmails: readonly string[];
  readonly allowUnverifiedEmail: boolean;
  readonly signin: SignInBehavior;
  readonly sessionTtlHours: number;
  readonly endpoints: {
    readonly authUrl: string;
    readonly tokenUrl: string;
    readonly userInfoUrl: string;
    readonly avatarOrigin: string;
  };
}

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export interface OidcTokenResponse {
  readonly access_token: string;
  readonly expires_in: number;
  readonly token_type: string;
  readonly scope?: string;
  readonly id_token?: string;
}

export interface VerifiedOidcClaims {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  readonly givenName?: string;
  readonly hd: string;
  readonly photoPath?: string;
}

export interface OidcUserInfoProfile {
  readonly sub?: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
  readonly givenName?: string;
  readonly hd?: string;
  readonly photoPath?: string;
}

export type IdTokenVerdict =
  | { readonly ok: true; readonly claims: VerifiedOidcClaims }
  | { readonly ok: false; readonly reason: string };

export type AvatarPhotoType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export interface AvatarPhoto {
  readonly bytes: Buffer;
  readonly type: AvatarPhotoType;
}

function readTrimmed(env: NodeJS.ProcessEnv, key: string): string {
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function parsePublicUrl(raw: string): {
  origin: string;
  host: string;
  isHttps: boolean;
  isLocalhost: boolean;
} {
  if (/[\0\r\n\t\s]/.test(raw)) {
    throw new Error('PUBLIC_URL must not contain whitespace or control characters.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      `Invalid PUBLIC_URL "${raw}". Must be an origin such as https://app.example.com.`
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(
      `Invalid PUBLIC_URL "${raw}". Protocol must be https:// (or http:// for localhost).`
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      `Invalid PUBLIC_URL "${raw}". Must be an origin without credentials, query, or fragment.`
    );
  }
  const afterScheme = raw.slice(parsed.protocol.length + 2);
  if (parsed.pathname !== '/' || afterScheme.includes('/')) {
    throw new Error(`Invalid PUBLIC_URL "${raw}". Must not include a path or trailing slash.`);
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLocalhost = LOCALHOST_HOSTS.has(hostname);
  const isHttps = parsed.protocol === 'https:';
  if (!isHttps && !isLocalhost) {
    throw new Error(
      `Invalid PUBLIC_URL "${raw}". Plain http:// is allowed only for localhost or 127.0.0.1.`
    );
  }
  return {
    origin: parsed.origin,
    host: parsed.host.toLowerCase(),
    isHttps,
    isLocalhost,
  };
}

function parseAllowedDomains(
  raw: string,
  iapDomains: readonly string[],
  hasAllowedEmails = false
): string[] {
  const source = raw || (iapDomains.length > 0 ? iapDomains.join(',') : hasAllowedEmails ? '' : '*');
  if (!source) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of source.split(',')) {
    const d = part.trim().toLowerCase();
    if (!d) continue;
    if (d === '*') return ['*'];
    if (!DOMAIN_RE.test(d)) {
      throw new Error(`Invalid OAUTH_ALLOWED_DOMAINS entry "${part.trim()}".`);
    }
    if (!seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out.length > 0 ? out : hasAllowedEmails ? [] : ['*'];
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedSsrfHost(rawHostname: string, isProd: boolean, allowLoopback = false): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;

  // Always block cloud metadata hosts & unspecified addresses in every environment
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === 'metadata.goog' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '0:0:0:0:0:0:0:0' ||
    host.endsWith('.metadata.google.internal')
  ) {
    return true;
  }

  // Block non-standard integer / hex / octal IPv4 encodings (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  if (/^0[0-7]+\./.test(host) || /\.0[0-7]+(?:\.|$)/.test(host)) return true;

  // Inspect IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe)
  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    const v4 = parseIpv4Octets(tail);
    if (v4) {
      return isBlockedIpv4(v4, isProd, allowLoopback);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      return isBlockedIpv4(
        [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff],
        isProd,
        allowLoopback
      );
    }
    return true;
  }

  // IPv6 checks
  if (host.includes(':')) {
    if (host === '::1' || /^0:0:0:0:0:0:0:1$/.test(host)) {
      return isProd && !allowLoopback;
    }
    // Link-local fe80::/10, ULA fc00::/7, multicast ff00::/8
    if (/^(?:fe[89ab]|fc|fd|ff)[0-9a-f]{0,2}:/.test(host)) {
      return true;
    }
    return false;
  }

  // IPv4 checks
  const v4 = parseIpv4Octets(host);
  if (v4) {
    return isBlockedIpv4(v4, isProd, allowLoopback);
  }

  // Hostname checks for internal/loopback names in production
  if (isProd && !allowLoopback) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.local')
    ) {
      return true;
    }
  }
  return false;
}

function isBlockedIpv4(
  [a, b]: [number, number, number, number],
  isProd: boolean,
  allowLoopback: boolean
): boolean {
  // Always block 0.0.0.0/8 and link-local / cloud metadata 169.254.0.0/16
  if (a === 0 || (a === 169 && b === 254)) return true;
  // Loopback 127.0.0.0/8
  if (a === 127) return isProd && !allowLoopback;
  // Private RFC1918 & CGNAT 100.64.0.0/10 in production
  if (isProd) {
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validateOidcEndpointUrl(
  raw: string,
  label: string,
  isProd: boolean,
  opts?: { allowLoopbackOverride?: boolean }
): void {
  if (!raw) return;
  if (/[\x00-\x1f\x7f\s]/.test(raw)) {
    throw new Error(`Invalid ${label} "${raw}". Must not contain whitespace or control characters.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label} "${raw}". Must be a valid URL.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Invalid ${label} "${raw}". Protocol must be https:// (or http:// for localhost).`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid ${label} "${raw}". Must not contain embedded credentials.`);
  }
  const rawAuthHost = /^https?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(raw)?.[1] || '';
  if (
    rawAuthHost &&
    (/^(?:0x[0-9a-f]+|\d+)$/i.test(rawAuthHost) ||
      /^0[0-7]+\./.test(rawAuthHost) ||
      /\.0[0-7]+(?:\.|$)/.test(rawAuthHost))
  ) {
    throw new Error(`Invalid ${label} "${raw}". Obfuscated numeric IP hostnames are not permitted.`);
  }
  const allowLoopback = Boolean(opts?.allowLoopbackOverride);
  if (isBlockedSsrfHost(parsed.hostname, isProd, allowLoopback)) {
    throw new Error(`Invalid ${label} "${raw}". Blocked private, loopback, or metadata host.`);
  }
  if (isProd && !allowLoopback && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${label} "${raw}". Production OIDC endpoints must use https://.`);
  }
}

async function readBoundedResponseText(res: Response, maxBytes = MAX_OIDC_JSON_BYTES): Promise<string> {
  const cl = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(cl) && cl > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error('OIDC upstream response exceeds maximum allowed size.');
  }
  if (!res.body) {
    const txt = await res.text();
    if (Buffer.byteLength(txt, 'utf8') > maxBytes) {
      throw new Error('OIDC upstream response exceeds maximum allowed size.');
    }
    return txt;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('OIDC upstream response exceeds maximum allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function parseAllowedEmails(raw: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const e = part.trim().toLowerCase();
    if (!e) continue;
    if (!EMAIL_RE.test(e)) {
      throw new Error(`Invalid OAUTH_ALLOWED_EMAILS entry "${part.trim()}".`);
    }
    if (!seen.has(e)) {
      seen.add(e);
      out.push(e);
    }
  }
  return out;
}

function parseBoundedInt(
  raw: string,
  key: string,
  min: number,
  max: number,
  fallback: number
): number {
  if (!raw) return fallback;
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Invalid ${key} "${raw}". Must be an integer between ${min} and ${max}.`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${key} "${raw}". Must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseSignInBehavior(raw: string, defaultBehavior: SignInBehavior): SignInBehavior {
  if (!raw) return defaultBehavior;
  const lower = raw.toLowerCase();
  if (lower === 'auto' || lower === 'page') return lower;
  throw new Error(`Invalid OAUTH_SIGNIN "${raw}". Must be "auto" or "page".`);
}

function parseBool(raw: string): boolean {
  return /^(1|true|yes|on)$/i.test(raw);
}

/**
 * Resolves OAuth 2.0 / Generic OIDC configuration from environment variables.
 * Supports Google OAuth (`GOOGLE_OAUTH_CLIENT_ID`/`SECRET`) OR generic OIDC
 * (`OIDC_CLIENT_ID`/`SECRET` + `OIDC_ISSUER` or explicit `OIDC_AUTH_URL`/`OIDC_TOKEN_URL`).
 * Partial or malformed OAuth configuration always fails closed with a clear startup Error.
 */
export function resolveOAuthConfig(
  env: NodeJS.ProcessEnv,
  iapConfig: IapAuthConfig,
  endpointsOverride?: OAuthEndpointsOverride
): OidcAuthConfig | null {
  const oidcClientId = readTrimmed(env, 'OIDC_CLIENT_ID');
  const oidcClientSecret = readTrimmed(env, 'OIDC_CLIENT_SECRET');
  const googleClientId = readTrimmed(env, 'GOOGLE_OAUTH_CLIENT_ID');
  const googleClientSecret = readTrimmed(env, 'GOOGLE_OAUTH_CLIENT_SECRET');

  const clientId = oidcClientId || googleClientId;
  const clientSecret = oidcClientSecret || googleClientSecret;

  const issuerUrl = (
    endpointsOverride?.issuer ||
    readTrimmed(env, 'OIDC_ISSUER') ||
    ''
  ).replace(/\/+$/, '');
  const explicitAuthUrl = endpointsOverride?.authUrl || readTrimmed(env, 'OIDC_AUTH_URL');
  const explicitTokenUrl = endpointsOverride?.tokenUrl || readTrimmed(env, 'OIDC_TOKEN_URL');
  const explicitUserInfoUrl =
    endpointsOverride?.userInfoUrl || readTrimmed(env, 'OIDC_USERINFO_URL');
  const explicitAvatarOrigin =
    endpointsOverride?.avatarOrigin || readTrimmed(env, 'OIDC_AVATAR_ORIGIN');

  const requireExplicit =
    parseBool(readTrimmed(env, 'REQUIRE_OAUTH_SESSION')) || iapConfig.authMode === 'oauth';
  const rawPublicUrl = readTrimmed(env, 'PUBLIC_URL');

  if (!clientId && !clientSecret) {
    if (requireExplicit) {
      throw new Error(
        'OAuth/OIDC mode requires OIDC_CLIENT_ID + OIDC_CLIENT_SECRET (or GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET).'
      );
    }
    return null;
  }

  if (!clientId || !clientSecret) {
    throw new Error(
      'Partial OAuth/OIDC configuration: both client ID and client secret must be set.'
    );
  }

  if (/\s/.test(clientId)) {
    throw new Error('OAuth/OIDC client ID must not contain whitespace.');
  }

  const isGoogleProvider =
    !issuerUrl &&
    !readTrimmed(env, 'OIDC_AUTH_URL') &&
    (Boolean(googleClientId) || clientId.endsWith('.apps.googleusercontent.com'));

  if (googleClientId && !oidcClientId && !googleClientId.endsWith('.apps.googleusercontent.com')) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID must end with .apps.googleusercontent.com.');
  }

  if (!isGoogleProvider && !issuerUrl) {
    throw new Error(
      'Generic OIDC requires OIDC_ISSUER (used for .well-known discovery and strict ID token issuer verification).'
    );
  }
  if (!isGoogleProvider && (Boolean(explicitAuthUrl) !== Boolean(explicitTokenUrl))) {
    throw new Error(
      'Partial explicit OIDC endpoints: set both OIDC_AUTH_URL and OIDC_TOKEN_URL, or omit both to use OIDC_ISSUER discovery.'
    );
  }

  const publicUrlInfo = rawPublicUrl ? parsePublicUrl(rawPublicUrl) : null;
  const isProd = env.NODE_ENV === 'production';
  const allowLoopbackOverride = Boolean(endpointsOverride);
  validateOidcEndpointUrl(issuerUrl, 'OIDC_ISSUER', isProd, { allowLoopbackOverride });
  validateOidcEndpointUrl(explicitAuthUrl, 'OIDC_AUTH_URL', isProd, { allowLoopbackOverride });
  validateOidcEndpointUrl(explicitTokenUrl, 'OIDC_TOKEN_URL', isProd, { allowLoopbackOverride });
  validateOidcEndpointUrl(explicitUserInfoUrl, 'OIDC_USERINFO_URL', isProd, { allowLoopbackOverride });
  validateOidcEndpointUrl(explicitAvatarOrigin, 'OIDC_AVATAR_ORIGIN', isProd, { allowLoopbackOverride });
  if (isProd && !publicUrlInfo && !endpointsOverride) {
    throw new Error(
      'PUBLIC_URL (e.g. https://offgridpwa.example.org) is required in production when OAuth/OIDC sign-in is enabled.'
    );
  }

  const allowedEmails = parseAllowedEmails(readTrimmed(env, 'OAUTH_ALLOWED_EMAILS'));
  const allowedDomains = parseAllowedDomains(
    readTrimmed(env, 'OAUTH_ALLOWED_DOMAINS'),
    iapConfig.allowedDomains ?? [],
    allowedEmails.length > 0
  );

  // Seamless with Cloud IAP by default: behind IAP, attempt silent prompt=none + login_hint first.
  const defaultSignin: SignInBehavior = iapConfig.authMode === 'iap' ? 'auto' : 'page';
  const signin = parseSignInBehavior(readTrimmed(env, 'OAUTH_SIGNIN'), defaultSignin);
  const sessionTtlHours = parseBoundedInt(
    readTrimmed(env, 'OAUTH_SESSION_TTL_HOURS'),
    'OAUTH_SESSION_TTL_HOURS',
    1,
    168,
    12
  );

  const providerName =
    readTrimmed(env, 'OIDC_PROVIDER_NAME') || (isGoogleProvider ? 'Google' : 'Single Sign-On');

  return Object.freeze({
    publicUrl: publicUrlInfo?.origin ?? null,
    publicHost: publicUrlInfo?.host ?? null,
    isHttps: publicUrlInfo ? publicUrlInfo.isHttps : isProd && !endpointsOverride,
    isLocalhost: publicUrlInfo ? publicUrlInfo.isLocalhost : !isProd || Boolean(endpointsOverride),
    isProd,
    hasEndpointsOverride: Boolean(endpointsOverride),
    isGoogleProvider,
    providerName,
    clientId,
    clientSecret,
    issuerUrl: issuerUrl || null,
    allowedDomains: Object.freeze(allowedDomains),
    allowedEmails: Object.freeze(allowedEmails),
    allowUnverifiedEmail: parseBool(readTrimmed(env, 'OIDC_ALLOW_UNVERIFIED_EMAIL')),
    signin,
    sessionTtlHours,
    endpoints: Object.freeze({
      authUrl: explicitAuthUrl || (isGoogleProvider ? DEFAULT_GOOGLE_OAUTH_AUTH_URL : ''),
      tokenUrl: explicitTokenUrl || (isGoogleProvider ? DEFAULT_GOOGLE_OAUTH_TOKEN_URL : ''),
      userInfoUrl:
        explicitUserInfoUrl || (isGoogleProvider ? DEFAULT_GOOGLE_USERINFO_URL : ''),
      avatarOrigin:
        explicitAvatarOrigin || (isGoogleProvider ? DEFAULT_GOOGLE_AVATAR_ORIGIN : ''),
    }),
  });
}

const discoveryCache = new Map<
  string,
  { resolved: ResolvedOidcEndpoints; expiresAt: number }
>();

export function clearOidcDiscoveryCache(): void {
  discoveryCache.clear();
}

/**
 * Resolves OIDC endpoints from explicit config or cached `.well-known/openid-configuration` discovery.
 */
export async function resolveOidcEndpoints(
  config: OidcAuthConfig
): Promise<ResolvedOidcEndpoints> {
  if (config.endpoints.authUrl && config.endpoints.tokenUrl) {
    const validIssuers = config.isGoogleProvider
      ? GOOGLE_ISSUERS
      : config.issuerUrl
        ? [config.issuerUrl, `${config.issuerUrl}/`]
        : [];
    return {
      issuer: config.issuerUrl || GOOGLE_ISSUERS[0],
      validIssuers,
      authUrl: config.endpoints.authUrl,
      tokenUrl: config.endpoints.tokenUrl,
      ...(config.endpoints.userInfoUrl ? { userInfoUrl: config.endpoints.userInfoUrl } : {}),
      ...(config.endpoints.avatarOrigin ? { avatarOrigin: config.endpoints.avatarOrigin } : {}),
    };
  }

  if (!config.issuerUrl) {
    throw new Error('OIDC endpoints are not configured.');
  }

  const now = Date.now();
  const cached = discoveryCache.get(config.issuerUrl);
  if (cached && cached.expiresAt > now) {
    return cached.resolved;
  }

  const wellKnownUrl = `${config.issuerUrl}/.well-known/openid-configuration`;
  validateOidcEndpointUrl(wellKnownUrl, 'OIDC discovery URL', config.isProd, {
    allowLoopbackOverride: config.hasEndpointsOverride,
  });
  const res = await fetch(wellKnownUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`OIDC discovery failed (${res.status}) for ${wellKnownUrl}`);
  }
  const rawDoc = await readBoundedResponseText(res, MAX_OIDC_JSON_BYTES);
  const parsedDoc = JSON.parse(rawDoc);
  if (!parsedDoc || typeof parsedDoc !== 'object' || Array.isArray(parsedDoc)) {
    throw new Error('OIDC discovery document must be a JSON object.');
  }
  const doc = parsedDoc as Record<string, unknown>;
  const authUrl = typeof doc.authorization_endpoint === 'string' ? doc.authorization_endpoint.trim() : '';
  const tokenUrl = typeof doc.token_endpoint === 'string' ? doc.token_endpoint.trim() : '';
  const userInfoUrl = typeof doc.userinfo_endpoint === 'string' ? doc.userinfo_endpoint.trim() : '';
  const rawDiscoveredIssuer =
    typeof doc.issuer === 'string' ? doc.issuer.trim().replace(/\/+$/, '') : '';

  // OIDC Discovery 1.0 §4.3: discovered `issuer` MUST exactly match the configured issuer URL
  if (!rawDiscoveredIssuer || rawDiscoveredIssuer !== config.issuerUrl) {
    throw new Error(
      `OIDC discovery issuer mismatch: expected "${config.issuerUrl}", got "${rawDiscoveredIssuer || '(empty)'}".`
    );
  }

  if (!authUrl || !tokenUrl) {
    throw new Error('OIDC discovery document is missing authorization_endpoint or token_endpoint.');
  }

  // Validate all discovered endpoints against anti-SSRF and HTTPS policies
  const urlOpts = { allowLoopbackOverride: config.hasEndpointsOverride };
  validateOidcEndpointUrl(authUrl, 'discovered authorization_endpoint', config.isProd, urlOpts);
  validateOidcEndpointUrl(tokenUrl, 'discovered token_endpoint', config.isProd, urlOpts);
  if (userInfoUrl) {
    validateOidcEndpointUrl(userInfoUrl, 'discovered userinfo_endpoint', config.isProd, urlOpts);
  }

  const resolved: ResolvedOidcEndpoints = {
    issuer: rawDiscoveredIssuer,
    validIssuers: [rawDiscoveredIssuer, `${rawDiscoveredIssuer}/`],
    authUrl,
    tokenUrl,
    ...(userInfoUrl ? { userInfoUrl } : {}),
    ...(config.endpoints.avatarOrigin ? { avatarOrigin: config.endpoints.avatarOrigin } : {}),
  };

  discoveryCache.set(config.issuerUrl, {
    resolved,
    expiresAt: now + DISCOVERY_TTL_MS,
  });
  return resolved;
}

export function generateOAuthState(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateOidcNonce(): string {
  return crypto.randomBytes(16).toString('base64url');
}

export function generateSessionId(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generatePkcePair(): PkcePair {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

export function fallbackDisplayName(email: string): string {
  const local = (email.split('@')[0] || 'Team Member').trim();
  const formatted = local
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
  return formatted || 'Team Member';
}

function cleanProfileString(raw: unknown, maxLen = 120): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\r\n\0|]/g, '').trim().slice(0, maxLen);
  return cleaned || undefined;
}

const CONSUMER_GOOGLE_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

export function isOAuthPrincipalAllowed(
  email: string,
  hd: string | undefined,
  allowedDomains: readonly string[],
  allowedEmails: readonly string[] = [],
  requireGoogleHdClaim = true
): boolean {
  const normalizedEmail = email.normalize('NFC').trim().toLowerCase();
  if (!normalizedEmail || /[\x00-\x1f\x7f\s]/.test(normalizedEmail)) return false;
  const emailParts = normalizedEmail.split('@');
  if (emailParts.length !== 2 || !emailParts[0] || !emailParts[1]) return false;
  const emailDomain = emailParts[1];

  if (allowedEmails.length > 0 && allowedEmails.includes(normalizedEmail)) {
    return true;
  }
  if (allowedDomains.includes('*')) return true;
  const normalizedHd = (hd || '').normalize('NFC').trim().toLowerCase();

  if (requireGoogleHdClaim) {
    // For Google OAuth, require verified `hd` claim for Workspace domains so consumer accounts
    // registered with a work email address cannot bypass Workspace domain restriction.
    if (normalizedHd) {
      return allowedDomains.includes(normalizedHd);
    }
    if (emailDomain && CONSUMER_GOOGLE_DOMAINS.has(emailDomain)) {
      return allowedDomains.includes(emailDomain);
    }
    return false;
  }

  // For generic OIDC IdPs (Okta, Entra ID, Keycloak, Auth0), check `hd` or verified email domain.
  if (normalizedHd && allowedDomains.includes(normalizedHd)) {
    return true;
  }
  return Boolean(emailDomain && allowedDomains.includes(emailDomain));
}

export function buildAuthorizationUrl(params: {
  config: OidcAuthConfig;
  endpoints: ResolvedOidcEndpoints;
  publicOrigin: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  silent: boolean;
  loginHint?: string;
}): string {
  const { config, endpoints, publicOrigin, state, nonce, codeChallenge, silent, loginHint } = params;
  const url = new URL(endpoints.authUrl);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', `${publicOrigin}/api/auth/callback`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (
    config.isGoogleProvider &&
    config.allowedDomains.length === 1 &&
    config.allowedDomains[0] !== '*'
  ) {
    url.searchParams.set('hd', config.allowedDomains[0]!);
  }
  if (silent) {
    url.searchParams.set('prompt', 'none');
  }
  if (loginHint) {
    url.searchParams.set('login_hint', loginHint);
  }
  return url.toString();
}

export async function exchangeAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  publicOrigin: string;
  config: OidcAuthConfig;
  endpoints: ResolvedOidcEndpoints;
}): Promise<
  { ok: true; data: OidcTokenResponse } | { ok: false; error: string; status: number }
> {
  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', params.code);
  form.set('code_verifier', params.codeVerifier);
  form.set('client_id', params.config.clientId);
  form.set('client_secret', params.config.clientSecret);
  form.set('redirect_uri', `${params.publicOrigin}/api/auth/callback`);

  try {
    const res = await fetch(params.endpoints.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(TOKEN_FETCH_TIMEOUT_MS),
    });
    const text = await readBoundedResponseText(res, MAX_OIDC_JSON_BYTES);
    let parsed: Record<string, unknown> | null = null;
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errCode =
        typeof parsed?.error === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(parsed.error)
          ? parsed.error
          : `http_${res.status}`;
      return { ok: false, error: errCode, status: res.status };
    }
    if (
      !parsed ||
      typeof parsed.access_token !== 'string' ||
      !parsed.access_token ||
      typeof parsed.expires_in !== 'number' ||
      !Number.isFinite(parsed.expires_in) ||
      parsed.expires_in <= 0
    ) {
      return { ok: false, error: 'malformed_token_response', status: res.status };
    }
    return {
      ok: true,
      data: {
        access_token: parsed.access_token,
        expires_in: parsed.expires_in,
        token_type: typeof parsed.token_type === 'string' ? parsed.token_type : 'Bearer',
        scope: typeof parsed.scope === 'string' ? parsed.scope : undefined,
        id_token:
          typeof parsed.id_token === 'string' && parsed.id_token ? parsed.id_token : undefined,
      },
    };
  } catch {
    return { ok: false, error: 'token_endpoint_unreachable', status: 502 };
  }
}

/**
 * Verifies claims of an OIDC ID token received directly over TLS from the provider's token endpoint
 * (`aud`, `iss`, `exp`, `iat`, `nonce`, `email_verified`, domain/email allowlist).
 */
export function verifyOidcIdTokenClaims(
  idToken: string | undefined,
  policy: {
    expectedClientId: string;
    expectedNonce: string;
    validIssuers?: readonly string[];
    allowedDomains: readonly string[];
    allowedEmails?: readonly string[];
    requireGoogleHdClaim?: boolean;
    allowUnverifiedEmail?: boolean;
    avatarOrigin?: string;
    nowMs?: number;
  }
): IdTokenVerdict {
  if (typeof idToken !== 'string' || !idToken || idToken.length > 16_384) {
    return { ok: false, reason: 'missing_id_token' };
  }
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return { ok: false, reason: 'malformed_id_token' };
  }
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'malformed_id_token' };
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'malformed_id_token' };
  }

  const audMatches =
    payload.aud === policy.expectedClientId ||
    (Array.isArray(payload.aud) && payload.aud.includes(policy.expectedClientId));
  if (!audMatches) {
    return { ok: false, reason: 'id_token_aud_mismatch' };
  }
  // OIDC Core §3.1.3.7: multi-audience tokens MUST carry azp === client_id; if azp is present, it MUST match
  if (Array.isArray(payload.aud) && payload.aud.length > 1) {
    if (payload.azp !== policy.expectedClientId) {
      return { ok: false, reason: 'id_token_azp_mismatch' };
    }
  } else if (payload.azp !== undefined && payload.azp !== policy.expectedClientId) {
    return { ok: false, reason: 'id_token_azp_mismatch' };
  }

  const allowedIssuers =
    policy.validIssuers && policy.validIssuers.length > 0 ? policy.validIssuers : GOOGLE_ISSUERS;
  if (typeof payload.iss !== 'string' || !allowedIssuers.includes(payload.iss)) {
    return { ok: false, reason: 'id_token_iss_mismatch' };
  }

  const nowSec = (policy.nowMs ?? Date.now()) / 1000;
  if (
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp + CLOCK_SKEW_SECONDS <= nowSec
  ) {
    return { ok: false, reason: 'id_token_expired' };
  }
  if (
    typeof payload.iat !== 'number' ||
    !Number.isFinite(payload.iat) ||
    payload.iat - CLOCK_SKEW_SECONDS > nowSec
  ) {
    return { ok: false, reason: 'id_token_iat_invalid' };
  }
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== 'number' ||
      !Number.isFinite(payload.nbf) ||
      payload.nbf - CLOCK_SKEW_SECONDS > nowSec)
  ) {
    return { ok: false, reason: 'id_token_nbf_invalid' };
  }
  const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce : '';
  if (!tokenNonce || !timingSafeStringEqual(tokenNonce, policy.expectedNonce)) {
    return { ok: false, reason: 'id_token_nonce_mismatch' };
  }

  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  if (!emailVerified && !policy.allowUnverifiedEmail) {
    return { ok: false, reason: 'email_not_verified' };
  }

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const email =
    typeof payload.email === 'string' ? payload.email.normalize('NFC').trim().toLowerCase() : '';
  const emailParts = email.split('@');
  if (
    !sub ||
    !email ||
    /[\x00-\x1f\x7f\s]/.test(email) ||
    emailParts.length !== 2 ||
    !emailParts[0] ||
    !emailParts[1]
  ) {
    return { ok: false, reason: 'missing_subject_or_email' };
  }

  const emailDomain = emailParts[1].toLowerCase();
  const rawHd =
    typeof payload.hd === 'string' && payload.hd.trim() ? payload.hd.trim().toLowerCase() : '';
  if (
    !isOAuthPrincipalAllowed(
      email,
      rawHd,
      policy.allowedDomains,
      policy.allowedEmails ?? [],
      policy.requireGoogleHdClaim ?? true
    )
  ) {
    return { ok: false, reason: 'hosted_domain_not_allowed' };
  }
  const hd = rawHd || emailDomain;

  const name = cleanProfileString(payload.name, 120) || fallbackDisplayName(email);
  const givenName = cleanProfileString(payload.given_name, 60);
  const photoPath = policy.avatarOrigin
    ? toAvatarPhotoPath(payload.picture, policy.avatarOrigin)
    : undefined;

  return {
    ok: true,
    claims: {
      sub,
      email,
      name,
      ...(givenName ? { givenName } : {}),
      hd,
      ...(photoPath ? { photoPath } : {}),
    },
  };
}

/**
 * Fetches verified user profile attributes from the OIDC UserInfo endpoint.
 * Never throws: returns null on transient network issues so verified ID token claims remain intact.
 */
export async function fetchOidcUserInfo(
  accessToken: string,
  userInfoUrl?: string,
  avatarOrigin?: string
): Promise<OidcUserInfoProfile | null> {
  if (!accessToken || !userInfoUrl) return null;
  try {
    const res = await fetch(userInfoUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(USERINFO_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const rawUserInfo = await readBoundedResponseText(res, MAX_OIDC_JSON_BYTES);
    const json = JSON.parse(rawUserInfo) as Record<string, unknown>;
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;

    const sub = cleanProfileString(json.sub, 128);
    const email = cleanProfileString(json.email, 254)?.toLowerCase();
    const emailVerified =
      json.email_verified === true || json.email_verified === 'true'
        ? true
        : json.email_verified === false || json.email_verified === 'false'
          ? false
          : undefined;
    const name = cleanProfileString(json.name, 120);
    const givenName = cleanProfileString(json.given_name, 60);
    const hd = cleanProfileString(json.hd, 120)?.toLowerCase();
    const photoPath = avatarOrigin ? toAvatarPhotoPath(json.picture, avatarOrigin) : undefined;

    if (!sub && !email && !name && !photoPath) return null;
    return {
      ...(sub ? { sub } : {}),
      ...(email ? { email } : {}),
      ...(emailVerified !== undefined ? { emailVerified } : {}),
      ...(name ? { name } : {}),
      ...(givenName ? { givenName } : {}),
      ...(hd ? { hd } : {}),
      ...(photoPath ? { photoPath } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Extracts only the validated path from a profile photo URL on the fixed allowlisted photo origin.
 * Rejects any non-matching origin, credentials, query params, fragments, or path traversal.
 */
export function toAvatarPhotoPath(
  rawUrl: unknown,
  allowedOrigin = DEFAULT_GOOGLE_AVATAR_ORIGIN
): string | undefined {
  if (!allowedOrigin || typeof rawUrl !== 'string' || rawUrl.length > MAX_PHOTO_URL_CHARS) {
    return undefined;
  }
  if (rawUrl.includes('..') || rawUrl.includes('\\') || /%[0-9a-f]{2}/i.test(rawUrl)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.origin !== allowedOrigin || url.username || url.password || url.search || url.hash) {
    return undefined;
  }
  const photoPath = url.pathname.replace(/=[A-Za-z0-9-]*$/, '');
  if (photoPath.length < 4 || photoPath.length > MAX_PHOTO_PATH_CHARS) return undefined;
  if (
    !/^\/[A-Za-z0-9_\-/.~]+$/.test(photoPath) ||
    photoPath.includes('..') ||
    photoPath.includes('//')
  ) {
    return undefined;
  }
  return photoPath;
}

export function avatarVersionToken(photoPath: string): string {
  return crypto
    .createHash('sha256')
    .update(`offgridpwa-avatar-v1:${photoPath}`)
    .digest('hex')
    .slice(0, 16);
}

function startsWithAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function sniffAvatarPhotoType(bytes: Uint8Array): AvatarPhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && startsWithAscii(bytes, 1, 'PNG\r\n\x1a\n')) {
    return 'image/png';
  }
  if (startsWithAscii(bytes, 0, 'RIFF') && startsWithAscii(bytes, 8, 'WEBP')) {
    return 'image/webp';
  }
  if (startsWithAscii(bytes, 0, 'GIF87a') || startsWithAscii(bytes, 0, 'GIF89a')) {
    return 'image/gif';
  }
  return null;
}

export async function fetchAvatarPhoto(
  photoPath: string,
  allowedOrigin = DEFAULT_GOOGLE_AVATAR_ORIGIN,
  fetchImpl: typeof fetch = fetch
): Promise<AvatarPhoto | null> {
  if (!allowedOrigin) return null;
  if (toAvatarPhotoPath(`${allowedOrigin}${photoPath}`, allowedOrigin) !== photoPath) {
    return null;
  }
  const sized = /\.[A-Za-z0-9]{2,5}$/.test(photoPath)
    ? photoPath
    : `${photoPath}${PHOTO_SIZE_DIRECTIVE}`;
  try {
    const res = await fetchImpl(`${allowedOrigin}${sized}`, {
      method: 'GET',
      headers: { Accept: 'image/*' },
      redirect: 'error',
      signal: AbortSignal.timeout(PHOTO_FETCH_TIMEOUT_MS),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (Number(res.headers.get('content-length') ?? '0') > MAX_PHOTO_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PHOTO_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks, total);
    const type = sniffAvatarPhotoType(bytes);
    return type ? { bytes, type } : null;
  } catch {
    return null;
  }
}

export class AvatarPhotoCache {
  private readonly entries = new Map<string, { photo: AvatarPhoto | null; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<AvatarPhoto | null>>();
  private readonly load: (photoPath: string) => Promise<AvatarPhoto | null>;

  constructor(
    allowedOrigin = DEFAULT_GOOGLE_AVATAR_ORIGIN,
    load?: (photoPath: string) => Promise<AvatarPhoto | null>
  ) {
    this.load = load ?? ((p) => fetchAvatarPhoto(p, allowedOrigin));
  }

  async get(photoPath: string, nowMs = Date.now()): Promise<AvatarPhoto | null> {
    const hit = this.entries.get(photoPath);
    if (hit && hit.expiresAt > nowMs) {
      this.entries.delete(photoPath);
      this.entries.set(photoPath, hit);
      return hit.photo;
    }
    let pending = this.inFlight.get(photoPath);
    if (!pending) {
      pending = this.load(photoPath)
        .catch(() => null)
        .finally(() => this.inFlight.delete(photoPath));
      this.inFlight.set(photoPath, pending);
    }
    const photo = await pending;
    this.entries.delete(photoPath);
    this.entries.set(photoPath, {
      photo,
      expiresAt: nowMs + (photo ? PHOTO_TTL_MS : PHOTO_MISS_TTL_MS),
    });
    while (this.entries.size > MAX_CACHED_PHOTOS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return photo;
  }
}
