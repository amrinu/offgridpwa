/**
 * Stateless AES-256-GCM sealed cookies, HKDF-SHA256 subkeys, and CSRF binding for
 * OffgridPWA authentication (OAuth 2.0 / Generic OIDC + optional Cloud IAP).
 *
 * Uses Node's built-in `node:crypto` exclusively (zero external cookie/crypto packages).
 * Cookies remain compact (~450–650 B) and strictly capped below the 4,096-byte browser limit.
 */
import crypto from 'node:crypto';
import type http from 'node:http';

const HKDF_SALT = 'offgridpwa-auth-hkdf-salt-v1';
const SESSION_KEY_INFO = 'offgridpwa-auth-session-v1';
const STATE_KEY_INFO = 'offgridpwa-auth-oauth-state-v1';
const CSRF_KEY_INFO = 'offgridpwa-auth-csrf-v1';

const SEAL_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
export const MAX_COOKIE_BYTES = 4096;

const WEAK_SECRET_PATTERNS = [
  /^(.)\1+$/,
  /^(0123456789|1234567890|abcdef|qwerty|password|changeme|secret|default|test)/i,
  /replace[-_ ]?me|your[-_ ]?secret|example/i,
];

export interface AuthSubkeys {
  readonly sessionKey: Buffer;
  readonly stateKey: Buffer;
  readonly csrfKey: Buffer;
}

export interface SessionCookiePayload {
  readonly v: 1;
  readonly sid: string;
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  readonly givenName?: string;
  readonly hd: string;
  /** Validated photo path on the configured avatar host (never an arbitrary URL). */
  readonly pic?: string;
  readonly provider: 'google-oauth' | 'oidc';
  readonly iapSub?: string;
  readonly iat: number;
  readonly exp: number;
}

export interface OAuthStateCookiePayload {
  readonly v: 1;
  readonly state: string;
  readonly verifier: string;
  readonly nonce: string;
  readonly returnPath: string;
  readonly mode: 'page' | 'tab';
  readonly silent: boolean;
  readonly exp: number;
}

/**
 * Validates that an explicitly configured `AUTH_SECRET` has sufficient length and entropy.
 * Rejects short, repeated, sequential, or placeholder secrets fail-closed.
 */
export function validateAuthSecretStrength(
  secret: string
): { ok: true } | { ok: false; reason: string } {
  const trimmed = secret.trim();
  const byteLen = Buffer.byteLength(trimmed, 'utf8');
  if (byteLen < 32) {
    return { ok: false, reason: 'AUTH_SECRET must be at least 32 bytes long.' };
  }
  for (const re of WEAK_SECRET_PATTERNS) {
    if (re.test(trimmed)) {
      return {
        ok: false,
        reason: 'AUTH_SECRET appears sequential, repeated, or a placeholder value.',
      };
    }
  }
  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 10) {
    return { ok: false, reason: 'AUTH_SECRET has insufficient character entropy.' };
  }
  return { ok: true };
}

/**
 * Resolves the root signing/encryption secret for HKDF subkeys.
 * - When `requireConfiguredSecret` is true (e.g. production OAuth/OIDC), `AUTH_SECRET` MUST be set and strong.
 * - When `AUTH_SECRET` is provided in any environment, it MUST pass strength validation.
 * - Otherwise (local dev/tests without `AUTH_SECRET`), generates a process-scoped 32-byte random key.
 */
export function resolveMasterAuthSecret(
  env: NodeJS.ProcessEnv,
  requireConfiguredSecret: boolean
): Buffer {
  const raw = typeof env.AUTH_SECRET === 'string' ? env.AUTH_SECRET.trim() : '';
  if (raw) {
    const check = validateAuthSecretStrength(raw);
    if (!check.ok) {
      throw new Error(`Invalid AUTH_SECRET: ${check.reason}`);
    }
    return Buffer.from(raw, 'utf8');
  }
  if (requireConfiguredSecret) {
    throw new Error(
      'AUTH_SECRET (>= 32 high-entropy bytes) is required in production when OAuth/OIDC sign-in is enabled.'
    );
  }
  return crypto.randomBytes(32);
}

function hkdfSubkey(masterSecret: string | Buffer, info: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', masterSecret, HKDF_SALT, info, 32));
}

export function deriveAuthSubkeys(masterSecret: string | Buffer): AuthSubkeys {
  return Object.freeze({
    sessionKey: hkdfSubkey(masterSecret, SESSION_KEY_INFO),
    stateKey: hkdfSubkey(masterSecret, STATE_KEY_INFO),
    csrfKey: hkdfSubkey(masterSecret, CSRF_KEY_INFO),
  });
}

export function sessionCookieName(isHttps: boolean): string {
  return isHttps ? '__Host-offgridpwa_session' : 'offgridpwa_session';
}

export function stateCookieName(isHttps: boolean): string {
  return isHttps ? '__Host-offgridpwa_oauth_state' : 'offgridpwa_oauth_state';
}

export function sealJsonPayload(payload: unknown, key: Buffer, aad: string): string {
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEAL_VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function unsealJsonPayload<T>(sealed: string, key: Buffer, aad: string): T | null {
  if (typeof sealed !== 'string' || sealed.length === 0 || sealed.length > 8192) return null;
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== SEAL_VERSION) return null;
  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || !ctB64) return null;
  if (!B64URL_RE.test(ivB64) || !B64URL_RE.test(tagB64) || !B64URL_RE.test(ctB64)) return null;
  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(ctB64, 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(plaintext.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

export function sealSessionCookieValue(
  payload: SessionCookiePayload,
  subkeys: AuthSubkeys
): string {
  return sealJsonPayload(payload, subkeys.sessionKey, SESSION_KEY_INFO);
}

export function unsealSessionCookieValue(
  raw: string,
  subkeys: AuthSubkeys
): SessionCookiePayload | null {
  const parsed = unsealJsonPayload<SessionCookiePayload>(
    raw,
    subkeys.sessionKey,
    SESSION_KEY_INFO
  );
  if (!parsed || parsed.v !== 1) return null;
  if (
    typeof parsed.sid !== 'string' || !parsed.sid ||
    typeof parsed.sub !== 'string' || !parsed.sub ||
    typeof parsed.email !== 'string' || !parsed.email || !parsed.email.includes('@') ||
    typeof parsed.name !== 'string' || !parsed.name ||
    typeof parsed.hd !== 'string' || !parsed.hd ||
    (parsed.provider !== 'google-oauth' && parsed.provider !== 'oidc') ||
    typeof parsed.iat !== 'number' || !Number.isFinite(parsed.iat) ||
    typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp) ||
    (parsed.givenName !== undefined && typeof parsed.givenName !== 'string') ||
    (parsed.pic !== undefined && typeof parsed.pic !== 'string') ||
    (parsed.iapSub !== undefined && typeof parsed.iapSub !== 'string')
  ) {
    return null;
  }
  return parsed;
}

export function sealOAuthStateCookieValue(
  payload: OAuthStateCookiePayload,
  subkeys: AuthSubkeys
): string {
  return sealJsonPayload(payload, subkeys.stateKey, STATE_KEY_INFO);
}

/**
 * Validates that a post-login redirect target stays strictly on the same origin
 * and never points to external hosts, protocol-relative URLs, backslashes, or `/api/*`.
 */
export function sanitizeReturnPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '/';
  try {
    const parsed = new URL(trimmed, 'https://offgridpwa.local');
    if (parsed.origin !== 'https://offgridpwa.local') return '/';
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath === '/api' || lowerPath.startsWith('/api/')) return '/';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}

export function unsealOAuthStateCookieValue(
  raw: string,
  subkeys: AuthSubkeys
): OAuthStateCookiePayload | null {
  const parsed = unsealJsonPayload<OAuthStateCookiePayload>(
    raw,
    subkeys.stateKey,
    STATE_KEY_INFO
  );
  if (!parsed || parsed.v !== 1) return null;
  if (
    typeof parsed.state !== 'string' || !parsed.state ||
    typeof parsed.verifier !== 'string' || !parsed.verifier ||
    typeof parsed.nonce !== 'string' || !parsed.nonce ||
    typeof parsed.returnPath !== 'string' ||
    sanitizeReturnPath(parsed.returnPath) !== parsed.returnPath ||
    (parsed.mode !== 'page' && parsed.mode !== 'tab') ||
    typeof parsed.silent !== 'boolean' ||
    typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)
  ) {
    return null;
  }
  return parsed;
}

export function deriveCsrfToken(subkeys: AuthSubkeys, sessionId: string): string {
  return crypto
    .createHmac('sha256', subkeys.csrfKey)
    .update(`offgridpwa-csrf-v1:${sessionId}`)
    .digest('base64url');
}

export function verifyCsrfToken(
  subkeys: AuthSubkeys,
  sessionId: string,
  provided: string
): boolean {
  if (!provided || !sessionId) return false;
  const expected = deriveCsrfToken(subkeys, sessionId);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieHeader(
  rawHeader: string | string[] | undefined
): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!rawHeader) return out;
  const joined = Array.isArray(rawHeader) ? rawHeader.join('; ') : rawHeader;
  for (const part of joined.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    let value = part.slice(idx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    if (!(name in out)) {
      out[name] = value;
    }
  }
  return out;
}

export function serializeCookie(
  name: string,
  value: string,
  opts: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Lax' | 'Strict';
    maxAgeSeconds: number;
    clear?: boolean;
  }
): string {
  const parts = [`${name}=${value}`, 'Path=/', `SameSite=${opts.sameSite}`];
  if (opts.clear) {
    parts.push('Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  } else {
    parts.push(`Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`);
  }
  if (opts.secure) parts.push('Secure');
  if (opts.httpOnly) parts.push('HttpOnly');
  return parts.join('; ');
}

export function appendSetCookie(res: http.ServerResponse, cookieHeaderValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieHeaderValue);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  if (list.includes(cookieHeaderValue)) return;
  list.push(cookieHeaderValue);
  res.setHeader('Set-Cookie', list);
}
