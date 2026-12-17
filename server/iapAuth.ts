import type { IncomingHttpHeaders } from 'node:http';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

const IAP_JWKS_URL = new URL('https://www.gstatic.com/iap/verify/public_key-jwk');
const remoteJwks = createRemoteJWKSet(IAP_JWKS_URL);

export type ServerAuthMode = 'local' | 'oauth' | 'iap';

export interface IapAuthConfig {
  authMode: ServerAuthMode;
  allowedEmail: string;
  allowedEmails?: string[];
  allowedDomains?: string[];
  iapAudiences: string[];
  requireJwtInIapMode: boolean;
}

export interface AuthResult {
  authorized: boolean;
  statusCode: number;
  email: string | null;
  sub?: string | null;
  hd?: string | null;
  name?: string | null;
  iapVerified?: boolean;
  authSource: 'iap-jwt+header' | 'iap-header' | 'oauth-delegated' | 'local-dev' | 'denied';
  reason?: string;
}

export type JwtVerifierFn = (
  token: string,
  audiences: string[]
) => Promise<JWTPayload>;

export async function defaultIapJwtVerifier(
  token: string,
  audiences: string[]
): Promise<JWTPayload> {
  if (!audiences || audiences.length === 0) {
    throw new Error('IAP_AUDIENCE must be configured to verify IAP JWT assertions.');
  }
  const verifyOptions: Parameters<typeof jwtVerify>[2] = {
    issuer: 'https://cloud.google.com/iap',
    algorithms: ['ES256'],
    audience: audiences,
  };
  const { payload } = await jwtVerify(token, remoteJwks, verifyOptions);
  return payload;
}

function normalizeEmailAddress(raw: string): string | null {
  const normalized = raw.normalize('NFC').trim().toLowerCase();
  if (!normalized || /[\x00-\x1f\x7f\s|]/.test(normalized)) return null;
  const parts = normalized.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return normalized;
}

export function parseIapEmailHeader(rawHeader: string | string[] | undefined): string | null {
  if (!rawHeader) return null;
  const val = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || /[\x00-\x1f\x7f|]/.test(trimmed)) return null;
  const colonIdx = trimmed.indexOf(':');
  const candidate = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed;
  return normalizeEmailAddress(candidate);
}

export function parseIapUserIdHeader(rawHeader: string | string[] | undefined): string | null {
  if (!rawHeader) return null;
  const val = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || /[\r\n\0|]/.test(trimmed)) return null;
  const colonIdx = trimmed.indexOf(':');
  const id = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed;
  return id || null;
}

function normalizeSubjectId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0|]/.test(trimmed)) return null;
  const colonIdx = trimmed.indexOf(':');
  const sub = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed;
  return sub || null;
}

function domainFromEmail(email: string | null): string | null {
  if (!email) return null;
  const normalized = normalizeEmailAddress(email);
  if (!normalized) return null;
  return normalized.split('@')[1] ?? null;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.normalize('NFC').trim().toLowerCase())
    .filter(Boolean);
}

export function isPrincipalAllowed(email: string, config: IapAuthConfig): boolean {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) {
    return false;
  }

  const allowedDomains = (config.allowedDomains ?? [])
    .map((d) => d.normalize('NFC').trim().toLowerCase())
    .filter(Boolean);
  const allowedEmails = (
    config.allowedEmails && config.allowedEmails.length > 0
      ? config.allowedEmails
      : config.allowedEmail
        ? [config.allowedEmail]
        : []
  )
    .map((e) => e.normalize('NFC').trim().toLowerCase())
    .filter(Boolean);

  if (allowedDomains.includes('*') || allowedEmails.includes('*')) {
    return true;
  }

  if (allowedEmails.includes(normalized)) {
    return true;
  }

  const domain = normalized.split('@')[1]!;
  return allowedDomains.includes(domain);
}

function hasOAuthCredentialsConfigured(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    (env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET) ||
      (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET)
  );
}

export function loadIapConfigFromEnv(env: NodeJS.ProcessEnv = process.env): IapAuthConfig {
  const defaultMode: ServerAuthMode =
    env.NODE_ENV === 'production'
      ? hasOAuthCredentialsConfigured(env)
        ? 'oauth'
        : 'iap'
      : 'local';
  const rawMode = (env.AUTH_MODE || defaultMode).trim().toLowerCase();
  const authMode: ServerAuthMode =
    rawMode === 'local' ? 'local' : rawMode === 'oauth' || rawMode === 'oidc' ? 'oauth' : 'iap';

  const rawUsers = [env.ALLOWED_IAP_USERS || '', env.ALLOWED_IAP_USER || '']
    .filter(Boolean)
    .join(',');
  const allowedEmails = parseCsvList(rawUsers);
  const localDevEmail = (env.LOCAL_DEV_EMAIL || 'developer@localhost').trim().toLowerCase();
  const allowedEmail = allowedEmails[0] || (authMode === 'local' ? localDevEmail : '');
  const allowedDomains = parseCsvList(env.ALLOWED_IAP_DOMAINS);

  const rawAud = env.IAP_AUDIENCE || '';
  const iapAudiences = rawAud
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const requireJwtInIapMode = env.IAP_REQUIRE_JWT !== 'false';

  return {
    authMode,
    allowedEmail,
    allowedEmails,
    allowedDomains,
    iapAudiences,
    requireJwtInIapMode,
  };
}

export async function authorizeRequest(
  headers: IncomingHttpHeaders,
  config: IapAuthConfig,
  verifyJwt: JwtVerifierFn = defaultIapJwtVerifier
): Promise<AuthResult> {
  // Standalone OAuth / OIDC mode delegates authentication to Layer-2 session cookies
  if (config.authMode === 'oauth') {
    return {
      authorized: true,
      statusCode: 200,
      email: null,
      sub: null,
      hd: null,
      name: null,
      iapVerified: false,
      authSource: 'oauth-delegated',
    };
  }

  const rawEmailHeader = headers['x-goog-authenticated-user-email'];
  const rawUserIdHeader = headers['x-goog-authenticated-user-id'];
  const rawJwtHeader = headers['x-goog-iap-jwt-assertion'];
  const jwtToken = Array.isArray(rawJwtHeader) ? rawJwtHeader[0] : rawJwtHeader;
  const parsedHeaderEmail = parseIapEmailHeader(rawEmailHeader);
  const parsedHeaderSub = parseIapUserIdHeader(rawUserIdHeader);

  // Defense-in-depth: whenever IAP headers are present (even in local mode), enforce allowlist match
  const hasAnyIapHeader = Boolean(rawEmailHeader || rawUserIdHeader || jwtToken);

  if (config.authMode === 'local' && !hasAnyIapHeader) {
    const devEmail = config.allowedEmail || 'developer@localhost';
    return {
      authorized: true,
      statusCode: 200,
      email: devEmail,
      sub: null,
      hd: domainFromEmail(devEmail),
      name: null,
      iapVerified: false,
      authSource: 'local-dev',
    };
  }

  // Must have X-Goog-Authenticated-User-Email matching allowlist
  if (!parsedHeaderEmail) {
    return {
      authorized: false,
      statusCode: 401,
      email: null,
      sub: null,
      iapVerified: false,
      authSource: 'denied',
      reason: 'Missing X-Goog-Authenticated-User-Email IAP header',
    };
  }

  if (!isPrincipalAllowed(parsedHeaderEmail, config)) {
    return {
      authorized: false,
      statusCode: 403,
      email: parsedHeaderEmail,
      sub: parsedHeaderSub,
      iapVerified: false,
      authSource: 'denied',
      reason: `Forbidden principal: ${parsedHeaderEmail} is not authorized`,
    };
  }

  // Verify cryptographic ES256 IAP JWT assertion when required or present
  if (config.authMode === 'iap' && config.requireJwtInIapMode && !jwtToken) {
    return {
      authorized: false,
      statusCode: 401,
      email: parsedHeaderEmail,
      sub: parsedHeaderSub,
      iapVerified: false,
      authSource: 'denied',
      reason: 'Missing X-Goog-IAP-JWT-Assertion token',
    };
  }

  if (jwtToken) {
    try {
      const payload = await verifyJwt(jwtToken, config.iapAudiences);
      const jwtEmail =
        typeof payload.email === 'string' ? (normalizeEmailAddress(payload.email) ?? '') : '';
      if (!jwtEmail || jwtEmail !== parsedHeaderEmail || !isPrincipalAllowed(jwtEmail, config)) {
        return {
          authorized: false,
          statusCode: 403,
          email: jwtEmail || parsedHeaderEmail,
          sub: parsedHeaderSub,
          iapVerified: false,
          authSource: 'denied',
          reason: 'IAP JWT email claim mismatch or unauthorized principal',
        };
      }
      const jwtSub = normalizeSubjectId(payload.sub);
      if (parsedHeaderSub && jwtSub && parsedHeaderSub !== jwtSub) {
        return {
          authorized: false,
          statusCode: 403,
          email: jwtEmail,
          sub: jwtSub,
          iapVerified: false,
          authSource: 'denied',
          reason: 'IAP JWT subject claim mismatch',
        };
      }
      const jwtHd =
        typeof payload.hd === 'string' && payload.hd.trim()
          ? payload.hd.trim().toLowerCase()
          : domainFromEmail(jwtEmail);
      const jwtName =
        typeof payload.name === 'string' && payload.name.trim()
          ? payload.name.replace(/[\r\n\0|]/g, '').trim().slice(0, 120)
          : null;
      return {
        authorized: true,
        statusCode: 200,
        email: jwtEmail,
        sub: jwtSub || parsedHeaderSub,
        hd: jwtHd,
        name: jwtName,
        iapVerified: true,
        authSource: 'iap-jwt+header',
      };
    } catch (err) {
      return {
        authorized: false,
        statusCode: 403,
        email: parsedHeaderEmail,
        sub: parsedHeaderSub,
        iapVerified: false,
        authSource: 'denied',
        reason: `Invalid IAP JWT assertion: ${err instanceof Error ? err.message : 'verification failed'}`,
      };
    }
  }

  return {
    authorized: true,
    statusCode: 200,
    email: parsedHeaderEmail,
    sub: parsedHeaderSub,
    hd: domainFromEmail(parsedHeaderEmail),
    name: null,
    iapVerified: false,
    authSource: 'iap-header',
  };
}
