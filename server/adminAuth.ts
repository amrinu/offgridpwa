import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type {
  AdminAuthMode,
  AdminRole,
  AdminSessionInfo,
  AuthProviderKind,
  StorageBackendKind,
} from '../src/types';
import type { RbacStore } from './rbacStore';

export interface AdminAuthResult {
  authorized: boolean;
  statusCode: number;
  session: AdminSessionInfo;
  reason?: string;
}

const PREPARED_PROVIDERS = [
  'PostgreSQL Role-Based Access Control (admin_users)',
  'OpenID Connect / OAuth 2.0 Verified Email',
  'Google Cloud Identity-Aware Proxy (IAP)',
];

export const RBAC_MATRIX: AdminSessionInfo['rbacMatrix'] = [
  {
    role: 'super_admin',
    label: 'Super Admin',
    permissions:
      'Full access: manage policy guides, categories, branding, assistant rules, updates, feedback, backups, and assign or remove admins.',
  },
  {
    role: 'editor',
    label: 'Policy Editor',
    permissions:
      'Upload, edit, and replace policy guides, review reported answers, and export usage logs.',
  },
  {
    role: 'auditor',
    label: 'Auditor (Read-Only)',
    permissions:
      'View policies, questions, model answers, feedback logs, and activity history without making changes.',
  },
];

export type AdminCapability =
  | 'read_admin'
  | 'edit_kb'
  | 'review_feedback'
  | 'export_backup'
  | 'read_rbac'
  | 'manage_rbac'
  | 'manage_branding'
  | 'manage_config'
  | 'manage_releases'
  | 'destructive_reset';

const ROLE_CAPABILITIES: Record<AdminRole, ReadonlySet<AdminCapability>> = {
  super_admin: new Set<AdminCapability>([
    'read_admin',
    'edit_kb',
    'review_feedback',
    'export_backup',
    'read_rbac',
    'manage_rbac',
    'manage_branding',
    'manage_config',
    'manage_releases',
    'destructive_reset',
  ]),
  editor: new Set<AdminCapability>([
    'read_admin',
    'edit_kb',
    'review_feedback',
    'export_backup',
  ]),
  auditor: new Set<AdminCapability>(['read_admin', 'read_rbac']),
};

export function roleHasCapability(role: AdminRole, capability: AdminCapability): boolean {
  return ROLE_CAPABILITIES[role]?.has(capability) ?? false;
}

function safeCompareSecret(candidate: string, expected: string): boolean {
  const bufA = Buffer.from(candidate, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.byteLength !== bufB.byteLength || bufA.byteLength === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function resolveAdminAuthMode(env: NodeJS.ProcessEnv = process.env): AdminAuthMode {
  const raw = (env.ADMIN_AUTH_MODE || '').trim().toLowerCase();
  if (raw === 'db-rbac') return 'db-rbac';
  if (raw === 'iap-rbac') return 'iap-rbac';
  if (raw === 'session-token') return 'session-token';
  if (raw === 'bypass-prepared') return 'bypass-prepared';
  // Fail-closed in production: enforce DB-backed RBAC whenever ADMIN_AUTH_MODE is omitted
  return env.NODE_ENV === 'production' ? 'db-rbac' : 'bypass-prepared';
}

function buildDeniedSession(params: {
  authMode: AdminAuthMode;
  email: string | null;
  name: string | null;
  authProvider?: AuthProviderKind;
  storageBackend?: StorageBackendKind;
}): AdminSessionInfo {
  return {
    authenticated: false,
    canAccessAdmin: false,
    loginRequired: true,
    authMode: params.authMode,
    role: 'auditor',
    operatorEmail: params.email,
    ...(params.name ? { operatorName: params.name } : {}),
    ...(params.authProvider ? { authProvider: params.authProvider } : {}),
    ...(params.storageBackend ? { storageBackend: params.storageBackend } : {}),
    preparedProviders: PREPARED_PROVIDERS,
    rbacMatrix: RBAC_MATRIX,
  };
}

/**
 * Synchronous admin authorization check (used for non-DB modes and unit tests).
 * In `db-rbac` mode, callers MUST use `authorizeAdminRequestAsync` with a backing `RbacStore`.
 */
export function authorizeAdminRequest(
  headers: IncomingHttpHeaders,
  env: NodeJS.ProcessEnv = process.env,
  verifiedEmail: string | null = null,
  verifiedName: string | null = null,
  authProvider?: AuthProviderKind,
  storageBackend?: StorageBackendKind
): AdminAuthResult {
  const authMode = resolveAdminAuthMode(env);
  const email = (verifiedEmail || '').trim().toLowerCase();

  if (authMode === 'bypass-prepared') {
    return {
      authorized: true,
      statusCode: 200,
      session: {
        authenticated: true,
        canAccessAdmin: true,
        loginRequired: false,
        authMode: 'bypass-prepared',
        role: 'super_admin',
        operatorEmail: email || 'developer@localhost',
        ...(verifiedName ? { operatorName: verifiedName } : {}),
        ...(authProvider ? { authProvider } : {}),
        ...(storageBackend ? { storageBackend } : {}),
        preparedProviders: PREPARED_PROVIDERS,
        rbacMatrix: RBAC_MATRIX,
      },
    };
  }

  if (authMode === 'db-rbac') {
    return {
      authorized: false,
      statusCode: 403,
      reason: 'Database role verification required to access Admin.',
      session: buildDeniedSession({
        authMode: 'db-rbac',
        email: email || null,
        name: verifiedName,
        authProvider,
        storageBackend,
      }),
    };
  }

  if (authMode === 'iap-rbac') {
    const allowedAdmins = (
      env.ADMIN_ALLOWED_EMAILS ||
      env.ADMIN_SEED_EMAILS ||
      env.ALLOWED_IAP_USER ||
      ''
    )
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!email || allowedAdmins.length === 0 || !allowedAdmins.includes(email)) {
      return {
        authorized: false,
        statusCode: 403,
        reason: 'Your account is not assigned an Admin role.',
        session: buildDeniedSession({
          authMode: 'iap-rbac',
          email: email || null,
          name: verifiedName,
          authProvider,
          storageBackend,
        }),
      };
    }
    return {
      authorized: true,
      statusCode: 200,
      session: {
        authenticated: true,
        canAccessAdmin: true,
        loginRequired: true,
        authMode: 'iap-rbac',
        role: 'super_admin',
        operatorEmail: email,
        ...(verifiedName ? { operatorName: verifiedName } : {}),
        ...(authProvider ? { authProvider } : {}),
        ...(storageBackend ? { storageBackend } : {}),
        preparedProviders: PREPARED_PROVIDERS,
        rbacMatrix: RBAC_MATRIX,
      },
    };
  }

  // authMode === 'session-token'
  const expectedSecret = (env.ADMIN_SESSION_SECRET || '').trim();
  const authHeader = Array.isArray(headers.authorization)
    ? headers.authorization[0]
    : headers.authorization;
  const bearerToken =
    authHeader && authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : null;
  const rawCookie = Array.isArray(headers.cookie) ? headers.cookie.join('; ') : headers.cookie;
  const cookieToken = extractCookieValue(rawCookie, 'offgridpwa_admin_session');
  const candidate = bearerToken || cookieToken || '';

  if (
    !expectedSecret ||
    expectedSecret.length < 16 ||
    !safeCompareSecret(candidate, expectedSecret)
  ) {
    return {
      authorized: false,
      statusCode: 401,
      reason: 'Admin session token required',
      session: buildDeniedSession({
        authMode: 'session-token',
        email: email || null,
        name: verifiedName,
        authProvider,
        storageBackend,
      }),
    };
  }

  return {
    authorized: true,
    statusCode: 200,
    session: {
      authenticated: true,
      canAccessAdmin: true,
      loginRequired: true,
      authMode: 'session-token',
      role: 'super_admin',
      operatorEmail: email || 'admin@localhost',
      ...(verifiedName ? { operatorName: verifiedName } : {}),
      ...(authProvider ? { authProvider } : {}),
      ...(storageBackend ? { storageBackend } : {}),
      preparedProviders: PREPARED_PROVIDERS,
      rbacMatrix: RBAC_MATRIX,
    },
  };
}

/**
 * Full async admin authorization backed by PostgreSQL (or in-memory) `RbacStore`.
 * Fail-closed: returns 403 when user has no active role and 503 if the store throws.
 */
export async function authorizeAdminRequestAsync(params: {
  headers: IncomingHttpHeaders;
  env?: NodeJS.ProcessEnv;
  verifiedEmail: string | null;
  verifiedName?: string | null;
  authProvider?: AuthProviderKind;
  rbacStore: RbacStore;
  touchAccess?: boolean;
}): Promise<AdminAuthResult> {
  const env = params.env ?? process.env;
  const authMode = resolveAdminAuthMode(env);
  const storageBackend = params.rbacStore.getStorageBackend();
  const email = (params.verifiedEmail || '').trim().toLowerCase();
  const name = params.verifiedName ?? null;

  if (authMode === 'bypass-prepared' || authMode === 'session-token') {
    const syncRes = authorizeAdminRequest(
      params.headers,
      env,
      email || null,
      name,
      params.authProvider,
      storageBackend
    );
    if (syncRes.authorized) {
      const activeCount = await params.rbacStore.countActiveUsers().catch(() => undefined);
      syncRes.session.activeAdminCount = activeCount;
    }
    return syncRes;
  }

  if (!email) {
    return {
      authorized: false,
      statusCode: 403,
      reason: 'A verified email account is required to access Admin.',
      session: buildDeniedSession({
        authMode,
        email: null,
        name,
        authProvider: params.authProvider,
        storageBackend,
      }),
    };
  }

  try {
    const record = await params.rbacStore.getActiveUser(email);
    if (!record || !record.isActive) {
      return {
        authorized: false,
        statusCode: 403,
        reason: `Your account (${email}) is not assigned an Admin role. Ask a Super Admin to grant access.`,
        session: buildDeniedSession({
          authMode,
          email,
          name,
          authProvider: params.authProvider,
          storageBackend,
        }),
      };
    }

    if (params.touchAccess) {
      void params.rbacStore.touchLastAccess(record.email);
    }

    const activeCount = await params.rbacStore.countActiveUsers().catch(() => undefined);
    return {
      authorized: true,
      statusCode: 200,
      session: {
        authenticated: true,
        canAccessAdmin: true,
        loginRequired: true,
        authMode,
        role: record.role,
        operatorEmail: record.email,
        operatorName: name || record.displayName || undefined,
        ...(params.authProvider ? { authProvider: params.authProvider } : {}),
        storageBackend,
        ...(activeCount !== undefined ? { activeAdminCount: activeCount } : {}),
        preparedProviders: PREPARED_PROVIDERS,
        rbacMatrix: RBAC_MATRIX,
      },
    };
  } catch {
    return {
      authorized: false,
      statusCode: 503,
      reason: 'Unable to verify admin role right now. Please try again shortly.',
      session: buildDeniedSession({
        authMode,
        email,
        name,
        authProvider: params.authProvider,
        storageBackend,
      }),
    };
  }
}
