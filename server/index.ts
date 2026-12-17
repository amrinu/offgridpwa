import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getPublicAiProviderStatus,
  resolveAiProviderConfig,
  type CloudMultimodalGenerateFn,
  type CloudStreamGeneratorFn,
} from './aiProvider';
import { authorizeRequest, loadIapConfigFromEnv, type JwtVerifierFn } from './iapAuth';
import { createAuthController } from './authRoutes';
import type { OAuthEndpointsOverride } from './oidcAuth';
import { authorizeAdminRequestAsync, resolveAdminAuthMode } from './adminAuth';
import {
  createAdminKnowledgeStore,
  handleAdminApiRequest,
  type PersistedAdminSnapshot,
} from './adminStore';
import {
  loadAdminSnapshotFromDb,
  saveAdminSnapshotToDb,
} from './adminStatePersistence';
import { createCorpusPackStreamer, streamBufferPack } from './corpusStreamer';
import {
  createPostgresClient,
  pingDatabase,
  resolveDatabaseConfig,
} from './db/client';
import { ensureDatabaseSchema } from './db/schema';
import { createDocumentConverter } from './documentConverter';
import { createHybridChatController } from './hybridChat';
import { createLogger } from './logger';
import { loadKnowledgePack } from './packLoader';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { parseSafeJson, safeHeaderToken } from './safeJson';
import {
  createMemoryRbacStore,
  createPostgresRbacStore,
  type RbacStore,
} from './rbacStore';
import {
  createPostgresTelemetryStore,
  createTelemetryStore,
  type TelemetryStore,
} from './telemetryStore';
import { createSseUpdateBroadcaster } from './updateManifest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Works both from tsx server/index.ts and bundled dist/server/index.mjs
const ROOT_DIR = existsAt(path.resolve(__dirname, '../../package.json'))
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '..');

function existsAt(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

const CLIENT_DIST = path.join(ROOT_DIR, 'dist', 'client');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

function setSecurityHeaders(res: http.ServerResponse, isHttps = false): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  method = 'GET'
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'Cache-Control': 'no-store',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

async function resolveStaticFile(urlPathname: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const relPath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (relPath.includes('..') || relPath.includes('\0') || relPath.includes('\\')) {
    return null;
  }

  for (const base of [CLIENT_DIST, PUBLIC_DIR]) {
    const candidate = path.resolve(base, relPath);
    if (!candidate.startsWith(base + path.sep) && candidate !== base) {
      continue;
    }
    try {
      const [realBase, realCandidate] = await Promise.all([
        fsp.realpath(base),
        fsp.realpath(candidate),
      ]);
      if (!realCandidate.startsWith(realBase + path.sep) && realCandidate !== realBase) {
        continue;
      }
      const st = await fsp.stat(realCandidate);
      if (st.isFile()) {
        return realCandidate;
      }
    } catch {
      // Try next root
    }
  }
  return null;
}

export interface AppServerOptions {
  cloudStreamFn?: CloudStreamGeneratorFn;
  cloudMultimodalFn?: CloudMultimodalGenerateFn;
  iapJwtVerifier?: JwtVerifierFn;
  oauthEndpoints?: OAuthEndpointsOverride;
  stateFilePath?: string | null;
  telemetryStatePath?: string | null;
  telemetryStore?: TelemetryStore;
  rbacStore?: RbacStore;
  readinessCheck?: () => Promise<boolean>;
  initialAdminSnapshot?: Partial<PersistedAdminSnapshot> | null;
  persistAdminSnapshot?: (
    snapshot: PersistedAdminSnapshot,
    actorEmail?: string | null
  ) => Promise<void>;
  onServerClose?: () => void | Promise<void>;
}

export type OffgridPWAHttpServer = http.Server & {
  gracefulShutdown: () => Promise<void>;
};

function resolveAdminStateFilePath(
  env: NodeJS.ProcessEnv,
  explicit?: string | null
): string | null {
  if (explicit !== undefined) return explicit;
  if (env.ADMIN_STATE_PATH === 'memory' || env.ADMIN_STATE_PATH === 'none') return null;
  if (env.ADMIN_STATE_PATH && env.ADMIN_STATE_PATH.trim()) {
    return env.ADMIN_STATE_PATH.trim();
  }
  if (env.DATA_DIR && env.DATA_DIR.trim()) {
    return path.join(env.DATA_DIR.trim(), 'admin-state.json');
  }
  if (env.NODE_ENV === 'test') return null;
  return '/tmp/offgridpwa-admin-state.json';
}

function resolveTelemetryStateFilePath(
  env: NodeJS.ProcessEnv,
  explicit?: string | null
): string | null {
  if (explicit !== undefined) return explicit;
  if (env.TELEMETRY_STATE_PATH === 'memory' || env.TELEMETRY_STATE_PATH === 'none') return null;
  if (env.TELEMETRY_STATE_PATH && env.TELEMETRY_STATE_PATH.trim()) {
    return env.TELEMETRY_STATE_PATH.trim();
  }
  if (env.DATA_DIR && env.DATA_DIR.trim()) {
    return path.join(env.DATA_DIR.trim(), 'telemetry.json');
  }
  if (env.NODE_ENV === 'test') return null;
  return '/tmp/offgridpwa-telemetry.json';
}

const MAX_TELEMETRY_SYNC_BYTES = 2 * 1024 * 1024;

function isSameOriginBrowserMutation(
  req: http.IncomingMessage,
  env: NodeJS.ProcessEnv,
  isHttpsReq = false
): boolean {
  const secFetchSiteRaw = req.headers['sec-fetch-site'];
  const secFetchSite = (Array.isArray(secFetchSiteRaw) ? secFetchSiteRaw[0] : secFetchSiteRaw || '')
    .trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const originRaw = req.headers.origin;
  const refererRaw = req.headers.referer;
  const originStr = (Array.isArray(originRaw) ? originRaw[0] : originRaw || '').trim();
  const refererStr = (Array.isArray(refererRaw) ? refererRaw[0] : refererRaw || '').trim();

  // Neither Origin nor Referer present: allow only non-cross-site CLI / direct server calls
  if (!originStr && !refererStr) {
    return true;
  }

  let candidateOriginUrl: URL;
  try {
    candidateOriginUrl = new URL(originStr || refererStr);
  } catch {
    return false;
  }
  if (candidateOriginUrl.protocol !== 'http:' && candidateOriginUrl.protocol !== 'https:') {
    return false;
  }

  // When PUBLIC_URL is configured, it is strictly authoritative (never fall through to X-Forwarded-Host)
  const pubUrlRaw = (env.PUBLIC_URL || '').trim();
  if (pubUrlRaw) {
    try {
      const pubUrl = new URL(pubUrlRaw);
      return candidateOriginUrl.origin.toLowerCase() === pubUrl.origin.toLowerCase();
    } catch {
      return false;
    }
  }

  const trustProxy =
    env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1' || Boolean(env.K_SERVICE);
  const rawHost = trustProxy
    ? Array.isArray(req.headers['x-forwarded-host'])
      ? req.headers['x-forwarded-host'][0]
      : req.headers['x-forwarded-host'] || req.headers.host || ''
    : Array.isArray(req.headers.host)
      ? req.headers.host[0]
      : req.headers.host || '';
  const hostHeader = rawHost.split(',').pop()?.trim().toLowerCase();
  if (
    hostHeader &&
    candidateOriginUrl.host.toLowerCase() === hostHeader &&
    (!isHttpsReq || candidateOriginUrl.protocol === 'https:')
  ) {
    return true;
  }
  return false;
}

async function readTelemetryBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (c: Buffer) => {
      if (settled) return;
      total += c.byteLength;
      if (total > MAX_TELEMETRY_SYNC_BYTES) {
        settled = true;
        reject(
          Object.assign(new Error('Telemetry sync payload exceeds 2 MB limit'), {
            statusCode: 413,
          })
        );
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const parsed = parseSafeJson(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Invalid telemetry JSON payload'), { statusCode: 400 }));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch (err) {
        if (err && typeof err === 'object' && 'statusCode' in err) {
          reject(err);
          return;
        }
        reject(Object.assign(new Error('Malformed telemetry JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createAppServer(
  env: NodeJS.ProcessEnv = process.env,
  options: AppServerOptions = {}
): OffgridPWAHttpServer {
  const log = createLogger('server', env);
  const authConfig = loadIapConfigFromEnv(env);
  const aiConfig = resolveAiProviderConfig(env);
  const aiStatus = getPublicAiProviderStatus(aiConfig);
  const knowledgePack = loadKnowledgePack(env);
  const packStreamer = createCorpusPackStreamer(knowledgePack);

  const authController = createAuthController({
    env,
    iapConfig: authConfig,
    oauthEndpoints: options.oauthEndpoints,
  });
  const sseBroadcaster = createSseUpdateBroadcaster();
  const stateFilePath = resolveAdminStateFilePath(env, options.stateFilePath);
  const telemetryStatePath = resolveTelemetryStateFilePath(env, options.telemetryStatePath);
  const adminStore = createAdminKnowledgeStore(
    (mf) => {
      sseBroadcaster.broadcastManifest(mf);
    },
    {
      stateFilePath,
      initialSnapshot: options.initialAdminSnapshot ?? null,
      knowledgePack,
      packStreamer,
      aiProviderStatus: options.cloudStreamFn
        ? { ...aiStatus, cloudAvailable: true }
        : aiStatus,
    }
  );
  const seedEmailsCsv = [env.ADMIN_SEED_EMAILS || '', env.ADMIN_ALLOWED_EMAILS || '']
    .filter(Boolean)
    .join(',');
  const rbacStore = options.rbacStore ?? createMemoryRbacStore({ seedEmailsCsv });
  const telemetryStore =
    options.telemetryStore ?? createTelemetryStore({ stateFilePath: telemetryStatePath });
  const documentConverter = createDocumentConverter({
    env,
    multimodalFn: options.cloudMultimodalFn,
    getCategories: () => adminStore.getCategories(),
  });
  const telemetryRateLimiter = new SlidingWindowRateLimiter({
    windowMs: 60_000,
    maxBuckets: 16_384,
  });
  const hybridChat = createHybridChatController({
    env,
    aiConfig,
    cloudStreamFn: options.cloudStreamFn,
    adminStore,
    telemetryStore,
    onTelemetryRecorded: () => {
      sseBroadcaster.broadcastTelemetryUpdate();
    },
  });

  let isDraining = false;

  const server = http.createServer(async (req, res) => {
    try {
      const xfProtoRaw = req.headers['x-forwarded-proto'];
      const xfProto = Array.isArray(xfProtoRaw) ? xfProtoRaw[0] : xfProtoRaw;
      const isHttpsReq =
        authController.isHttps ||
        xfProto?.split(',').pop()?.trim().toLowerCase() === 'https';
      setSecurityHeaders(res, isHttpsReq);

      const method = req.method || 'GET';
      if (
        !req.url ||
        (method !== 'GET' &&
          method !== 'HEAD' &&
          method !== 'POST' &&
          method !== 'PUT' &&
          method !== 'PATCH' &&
          method !== 'DELETE')
      ) {
        sendJson(res, 405, { error: 'Method Not Allowed' }, method);
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url, 'http://localhost');
      } catch {
        sendJson(res, 400, { error: 'Bad Request' }, method);
        return;
      }
      const pathname = parsedUrl.pathname;

      try {
        decodeURIComponent(pathname);
      } catch {
        sendJson(res, 400, { error: 'Malformed URI path' }, method);
        return;
      }

      // Pre-auth liveness probe (zero Host reflection, no-store)
      if (pathname === '/healthz') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method Not Allowed' }, method);
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'offgridpwa',
            version: adminStore.getSystemRelease().version,
          },
          method
        );
        return;
      }

      // Pre-auth readiness probe (draining check + DB readiness when Postgres is attached)
      if (pathname === '/readyz') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method Not Allowed' }, method);
          return;
        }
        if (isDraining) {
          sendJson(res, 503, { ok: false, service: 'offgridpwa', status: 'draining' }, method);
          return;
        }
        if (options.readinessCheck) {
          const dbOk = await options.readinessCheck().catch(() => false);
          if (!dbOk) {
            sendJson(
              res,
              503,
              { ok: false, service: 'offgridpwa', db: 'unreachable' },
              method
            );
            return;
          }
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'offgridpwa',
            db: options.readinessCheck ? 'ready' : telemetryStore.getStorageBackend(),
            aiProvider: aiStatus.activeProvider,
          },
          method
        );
        return;
      }

      // Layer-1: Cloud IAP check when AUTH_MODE=iap (or IAP headers present)
      const auth = await authorizeRequest(req.headers, authConfig, options.iapJwtVerifier);
      if (!auth.authorized) {
        sendJson(
          res,
          auth.statusCode,
          {
            error: 'Access Denied',
            message:
              auth.reason ||
              'Restricted to authorized users or domains admitted by Identity-Aware Proxy.',
          },
          method
        );
        return;
      }

      // Layer-2: OAuth 2.0 / OIDC + IAP session routes
      if (pathname.startsWith('/api/auth/')) {
        await authController.handleAuthRoute(req, res, parsedUrl, method, auth);
        return;
      }

      const sendApiJson = (
        targetRes: http.ServerResponse,
        status: number,
        body: unknown,
        reqMethod = method
      ) => {
        if (pathname.startsWith('/api/')) {
          const sysRel = adminStore.getSystemRelease();
          targetRes.setHeader(
            'X-OffgridPWA-Sys-Version',
            safeHeaderToken(sysRel.version, '1.0.0')
          );
          targetRes.setHeader(
            'X-OffgridPWA-Build-Id',
            safeHeaderToken(sysRel.buildId, 'v1-1.0.0')
          );
          targetRes.setHeader('X-OffgridPWA-Kb-Revision', String(adminStore.getRevision()));
          targetRes.setHeader(
            'X-OffgridPWA-Branding-Revision',
            String(adminStore.getBrandingRevision())
          );
        }
        sendJson(targetRes, status, body, reqMethod);
      };

      if (pathname.startsWith('/api/')) {
        const sysRel = adminStore.getSystemRelease();
        res.setHeader('X-OffgridPWA-Sys-Version', safeHeaderToken(sysRel.version, '1.0.0'));
        res.setHeader('X-OffgridPWA-Build-Id', safeHeaderToken(sysRel.buildId, 'v1-1.0.0'));
        res.setHeader('X-OffgridPWA-Kb-Revision', String(adminStore.getRevision()));
        res.setHeader(
          'X-OffgridPWA-Branding-Revision',
          String(adminStore.getBrandingRevision())
        );

        // Enforce strict same-origin CSRF check on all browser API state mutations
        if (
          (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
          !isSameOriginBrowserMutation(req, env, isHttpsReq)
        ) {
          sendApiJson(res, 403, { error: 'Cross-origin API mutation rejected' }, method);
          return;
        }
      }

      // Layer-3: Fail-closed verified user session enforcement on ALL protected /api/* routes
      const verifiedSession = pathname.startsWith('/api/')
        ? authController.resolveSession(req, auth)
        : null;
      if (
        pathname.startsWith('/api/') &&
        (!verifiedSession || !verifiedSession.authenticated || !verifiedSession.user)
      ) {
        if (verifiedSession?.shouldClearCookie) {
          authController.clearSessionCookie(res);
        }
        sendApiJson(
          res,
          401,
          {
            error: verifiedSession?.reason || 'unauthenticated',
            message: 'Sign-in is required to access OffgridPWA services.',
          },
          method
        );
        return;
      }

      const activeUser = verifiedSession?.user ?? null;
      const verifiedEmail = activeUser?.email || auth.email || '';
      const verifiedName = activeUser?.name || auth.name || null;

      if (pathname.startsWith('/api/admin/')) {
        const adminAuth = await authorizeAdminRequestAsync({
          headers: req.headers,
          env,
          verifiedEmail,
          verifiedName,
          authProvider: activeUser?.authProvider,
          rbacStore,
          touchAccess: true,
        });
        if (!adminAuth.authorized) {
          sendApiJson(
            res,
            adminAuth.statusCode,
            {
              error: 'Admin Access Required',
              reason: adminAuth.reason,
              auth: adminAuth.session,
            },
            method
          );
          return;
        }
        await handleAdminApiRequest({
          req,
          res,
          pathname,
          searchParams: parsedUrl.searchParams,
          method,
          store: adminStore,
          session: adminAuth.session,
          documentConverter,
          telemetryStore,
          rbacStore,
          shardCount: packStreamer.shardCount,
          onTelemetryMutated: () => {
            sseBroadcaster.broadcastTelemetryUpdate();
          },
          onRbacMutated: (targetEmail: string) => {
            sseBroadcaster.revokeAdminForPrincipal(targetEmail);
          },
          persistSnapshot: options.persistAdminSnapshot,
          sendJson: sendApiJson,
        });
        return;
      }

      if (pathname === '/api/telemetry/sync') {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' }, method);
          return;
        }
        const principal = verifiedEmail || 'anonymous';
        const rate = telemetryRateLimiter.consume(principal, 60);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          sendApiJson(res, 429, { error: 'Telemetry sync rate limit exceeded' }, method);
          return;
        }
        try {
          const body = await readTelemetryBody(req);
          const rawEvents = Array.isArray(body.events)
            ? body.events
            : body.event
              ? [body.event]
              : [];
          const result = await telemetryStore.upsertBatch(rawEvents, {
            email: verifiedEmail,
            name: verifiedName,
            authProvider: activeUser?.authProvider ?? null,
          });
          if (result.accepted > 0) {
            sseBroadcaster.broadcastTelemetryUpdate();
          }
          sendApiJson(res, 200, result, method);
        } catch (err) {
          const status =
            err && typeof err === 'object' && 'statusCode' in err
              ? Number((err as { statusCode: number }).statusCode)
              : 500;
          if (status >= 400 && status < 500) {
            sendApiJson(
              res,
              status,
              { error: err instanceof Error ? err.message : 'Invalid telemetry sync request' },
              method
            );
          } else {
            log.error('telemetry_sync_error', { error: err });
            sendApiJson(res, 500, { error: 'Telemetry sync failed' }, method);
          }
        }
        return;
      }

      if (pathname === '/api/chat/hybrid') {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' }, method);
          return;
        }
        await hybridChat.handleRequest(req, res, verifiedEmail, {
          email: verifiedEmail,
          name: verifiedName,
          authProvider: activeUser?.authProvider ?? null,
        });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method Not Allowed' }, method);
        return;
      }

      if (pathname === '/api/workspace/state') {
        const adminCheck = await authorizeAdminRequestAsync({
          headers: req.headers,
          env,
          verifiedEmail,
          verifiedName,
          authProvider: activeUser?.authProvider,
          rbacStore,
          touchAccess: false,
        });
        sendJson(res, 200, adminStore.buildWorkspaceState(adminCheck.session), method);
        return;
      }

      if (pathname === '/api/me') {
        const adminCheck = await authorizeAdminRequestAsync({
          headers: req.headers,
          env,
          verifiedEmail,
          verifiedName,
          authProvider: activeUser?.authProvider,
          rbacStore,
          touchAccess: false,
        });
        sendJson(
          res,
          200,
          {
            email: activeUser?.email || auth.email,
            name: activeUser?.name || null,
            ...(activeUser?.givenName ? { givenName: activeUser.givenName } : {}),
            sub: activeUser?.sub || auth.sub || null,
            hd: activeUser?.hd || auth.hd || null,
            ...(activeUser?.avatarUrl ? { avatarUrl: activeUser.avatarUrl } : {}),
            authProvider: activeUser?.authProvider || 'local-dev',
            authSource: auth.authSource,
            authMode: authConfig.authMode,
            adminAuthMode: adminCheck.session.authMode,
            isAdmin: adminCheck.authorized,
            adminRole: adminCheck.authorized ? adminCheck.session.role : null,
            iapActive: verifiedSession?.iapActive ?? false,
            oauthConfigured: verifiedSession?.oauthConfigured ?? false,
            aiProvider: aiStatus.activeProvider,
            cloudAiAvailable: Boolean(options.cloudStreamFn) || aiStatus.cloudAvailable,
            service: 'offgridpwa',
            allowedDomains: authConfig.allowedDomains ?? [],
          },
          method
        );
        return;
      }

      if (pathname === '/api/updates/stream') {
        const adminCheck = await authorizeAdminRequestAsync({
          headers: req.headers,
          env,
          verifiedEmail,
          verifiedName,
          authProvider: activeUser?.authProvider,
          rbacStore,
          touchAccess: false,
        });
        const attached = sseBroadcaster.attachClient(req, res, adminStore.buildUpdateManifest(), {
          isAdmin: adminCheck.authorized,
          principal: verifiedEmail || req.socket?.remoteAddress || 'anon',
        });
        if (!attached) {
          res.setHeader('Retry-After', '5');
          sendApiJson(res, 429, { error: 'Too many active update streams' }, method);
        }
        return;
      }

      if (pathname === '/api/updates/manifest') {
        sendJson(res, 200, adminStore.buildUpdateManifest(), method);
        return;
      }

      if (pathname === '/api/kb/manifest') {
        sendJson(res, 200, packStreamer.buildKbManifest(adminStore.getShardRevisions()), method);
        return;
      }

      if (pathname === '/api/kb/fast-pack') {
        streamBufferPack(
          res,
          packStreamer.getFastPackBuffer(adminStore.getAllSections()),
          'OFFGRIDPWA-FAST-INDEX',
          { method, headers: req.headers }
        );
        return;
      }

      const shardMatch = pathname.match(/^\/api\/kb\/shards\/(\d+)$/);
      if (shardMatch) {
        const shardId = Number(shardMatch[1]);
        if (!Number.isInteger(shardId) || shardId < 0 || shardId >= packStreamer.shardCount) {
          sendJson(
            res,
            404,
            { error: `Shard index out of range (0..${packStreamer.shardCount - 1})` },
            method
          );
          return;
        }
        const shardBuf = packStreamer.getShardBuffer(
          shardId,
          adminStore.getShardRevision(shardId)
        );
        streamBufferPack(
          res,
          shardBuf,
          `OFFGRIDPWA-SHARD-${String(shardId).padStart(2, '0')}`,
          { method, headers: req.headers }
        );
        return;
      }

      if (pathname === '/api/gemma-shards/manifest') {
        const mfPath = await resolveStaticFile(
          '/models/gemma-3-1b-it-ONNX/shard-manifest.json'
        );
        if (!mfPath) {
          sendJson(
            res,
            404,
            { error: 'On-device Gemma 3 shard manifest not staged. Run `npm run fetch:model` to enable local model hosting.' },
            method
          );
          return;
        }
        const raw = await fsp.readFile(mfPath, 'utf8');
        sendJson(res, 200, JSON.parse(raw), method);
        return;
      }

      const gemmaShardMatch = pathname.match(/^\/api\/gemma-shards\/(\d+)$/);
      if (gemmaShardMatch) {
        const idx = Number(gemmaShardMatch[1]);
        const partName = `part-${String(idx).padStart(2, '0')}.bin`;
        const partPath = await resolveStaticFile(
          `/models/gemma-3-1b-it-ONNX/shards/${partName}`
        );
        if (!partPath) {
          sendJson(res, 404, { error: `Gemma shard ${idx} not found` }, method);
          return;
        }
        const st = await fsp.stat(partPath);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(st.size),
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-OffgridPWA-Pack-Verified': '1',
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const rs = fs.createReadStream(partPath);
        res.on('close', () => {
          if (!rs.destroyed) rs.destroy();
        });
        rs.on('error', () => res.destroy());
        rs.pipe(res);
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'API route not found' }, method);
        return;
      }

      // Dynamic Brand-Aware Web App Manifest
      if (pathname === '/manifest.webmanifest') {
        const basePath = await resolveStaticFile('/manifest.webmanifest');
        if (basePath) {
          const baseManifest = JSON.parse(await fsp.readFile(basePath, 'utf8')) as Record<
            string,
            unknown
          >;
          const br = adminStore.getBranding();
          const dynamicManifest = {
            ...baseManifest,
            name:
              br.appName === 'OffgridPWA'
                ? 'OffgridPWA — Offline Policy & Operations Assistant'
                : `${br.appName} — ${br.organizationName}`,
            short_name: br.appName.slice(0, 24),
            theme_color: br.defaultTheme === 'dark' ? '#13161E' : '#EFF2F6',
            background_color: br.defaultTheme === 'dark' ? '#13161E' : '#EFF2F6',
          };
          const payload = JSON.stringify(dynamicManifest, null, 2);
          res.writeHead(200, {
            'Content-Type': 'application/manifest+json; charset=utf-8',
            'Content-Length': String(Buffer.byteLength(payload)),
            'Cache-Control': 'no-cache',
          });
          if (method === 'HEAD') {
            res.end();
            return;
          }
          res.end(payload);
          return;
        }
      }

      // Direct stream-concatenation fallback if model_q4.onnx_data is requested directly
      if (pathname === '/models/gemma-3-1b-it-ONNX/onnx/model_q4.onnx_data') {
        const mfPath = await resolveStaticFile(
          '/models/gemma-3-1b-it-ONNX/shard-manifest.json'
        );
        if (mfPath) {
          const mf = JSON.parse(await fsp.readFile(mfPath, 'utf8')) as {
            totalDataBytes: number;
            shards: Array<{ fileName: string }>;
          };
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(mf.totalDataBytes),
            'Cache-Control': 'public, max-age=3600',
          });
          if (method === 'HEAD') {
            res.end();
            return;
          }
          for (const s of mf.shards) {
            if (res.destroyed) break;
            const sp = await resolveStaticFile(
              `/models/gemma-3-1b-it-ONNX/shards/${s.fileName}`
            );
            if (!sp) break;
            await new Promise<void>((resolve, reject) => {
              const rs = fs.createReadStream(sp);
              rs.on('end', resolve);
              rs.on('error', reject);
              rs.pipe(res, { end: false });
            });
          }
          res.end();
          return;
        }
      }

      // Static Asset & PWA Shell Serving (SPA routes: /, /admin, /share-target)
      let filePath = await resolveStaticFile(pathname);
      const isAssetPrefix =
        pathname.startsWith('/assets/') ||
        pathname.startsWith('/models/') ||
        pathname.startsWith('/wasm/') ||
        pathname.startsWith('/icons/');

      if (!filePath && !isAssetPrefix && !path.extname(pathname)) {
        filePath = await resolveStaticFile('/index.html');
      }

      if (!filePath) {
        sendJson(res, 404, { error: 'Not Found' }, method);
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const stat = await fsp.stat(filePath);

      let cacheControl = 'public, max-age=3600';
      if (
        pathname === '/sw.js' ||
        pathname === '/boot.js' ||
        ext === '.html' ||
        ext === '.webmanifest'
      ) {
        cacheControl = 'no-cache';
      } else if (pathname.startsWith('/assets/')) {
        cacheControl = 'public, max-age=31536000, immutable';
      }

      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Length': String(stat.size),
        'Cache-Control': cacheControl,
      };
      if (pathname === '/sw.js') {
        headers['Service-Worker-Allowed'] = '/';
      }

      res.writeHead(200, headers);
      if (method === 'HEAD') {
        res.end();
        return;
      }

      const readStream = fs.createReadStream(filePath);
      res.on('close', () => {
        if (!readStream.destroyed) readStream.destroy();
      });
      readStream.on('error', () => {
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'Failed to stream static file' }, method);
        } else {
          res.destroy();
        }
      });
      readStream.pipe(res);
    } catch (err) {
      log.error('request_unhandled_error', { error: err });
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      } else {
        res.destroy();
      }
    }
  }) as OffgridPWAHttpServer;

  let shutdownPromise: Promise<void> | null = null;
  server.gracefulShutdown = async (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      isDraining = true;
      // 1. Immediately terminate long-lived SSE & active AI streams so HTTP server drains cleanly
      sseBroadcaster.closeAll();
      hybridChat.abortAll();
      // 2. Stop accepting new connections and close idle keep-alive sockets
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeIdleConnections?.();
      });
      // 3. Flush/close external resources (PostgreSQL pool, etc.)
      if (options.onServerClose) {
        await Promise.resolve(options.onServerClose()).catch(() => {});
      }
    })();
    return shutdownPromise;
  };

  server.on('close', () => {
    sseBroadcaster.closeAll();
    hybridChat.abortAll();
  });

  return server;
}

export async function createConfiguredAppServer(
  env: NodeJS.ProcessEnv = process.env
): Promise<{ server: OffgridPWAHttpServer; dbMode: string }> {
  const dbConfig = resolveDatabaseConfig(env);
  if (!dbConfig) {
    if (env.DB_REQUIRED === 'true') {
      throw new Error(
        'DB_REQUIRED=true, but no PostgreSQL connection (DATABASE_URL, DB_HOST, or CLOUDSQL_INSTANCE) is configured.'
      );
    }
    return { server: createAppServer(env), dbMode: 'local-file' };
  }

  const sql = createPostgresClient(dbConfig);
  const ok = await pingDatabase(sql);
  if (!ok) {
    await sql.end({ timeout: 3 }).catch(() => {});
    throw new Error('Failed to verify PostgreSQL connectivity (SELECT 1).');
  }

  const seedEmailsCsv = [env.ADMIN_SEED_EMAILS || '', env.ADMIN_ALLOWED_EMAILS || '']
    .filter(Boolean)
    .join(',');
  await ensureDatabaseSchema(sql, { seedEmailsCsv });

  const initialAdminSnapshot = await loadAdminSnapshotFromDb<PersistedAdminSnapshot>(sql);
  const rbacStore = createPostgresRbacStore(sql);
  const telemetryStore = createPostgresTelemetryStore(sql);

  const server = createAppServer(env, {
    stateFilePath: null,
    telemetryStatePath: null,
    rbacStore,
    telemetryStore,
    readinessCheck: () => pingDatabase(sql, 2500),
    initialAdminSnapshot,
    persistAdminSnapshot: async (snapshot, actorEmail) => {
      await saveAdminSnapshotToDb(sql, snapshot, snapshot.revision, actorEmail);
    },
    onServerClose: async () => {
      await sql.end({ timeout: 5 });
    },
  });

  const label =
    dbConfig.mode === 'cloudsql-socket' && dbConfig.instanceConnectionName
      ? `cloud-sql:${dbConfig.instanceConnectionName}/${dbConfig.database}`
      : `postgres:${dbConfig.mode}/${dbConfig.database}`;
  return { server, dbMode: label };
}

// Start server when invoked directly
const isDirectMain =
  Boolean(process.argv[1]) && /(?:^|[\\/])server[\\/]index\.(?:ts|mjs)$/.test(process.argv[1]);

if (isDirectMain) {
  const log = createLogger('server', process.env);
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';

  void createConfiguredAppServer(process.env)
    .then(({ server, dbMode }) => {
      let shuttingDown = false;
      const onSignal = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        log.info('shutdown_initiated', { signal });
        const forceTimer = setTimeout(() => {
          log.warn('shutdown_forced_exit');
          process.exit(1);
        }, 10_000);
        forceTimer.unref();
        void server.gracefulShutdown().then(() => {
          clearTimeout(forceTimer);
          log.info('shutdown_complete');
          process.exit(0);
        });
      };
      process.on('SIGTERM', () => onSignal('SIGTERM'));
      process.on('SIGINT', () => onSignal('SIGINT'));

      server.listen(port, host, () => {
        const cfg = loadIapConfigFromEnv(process.env);
        const adminMode = resolveAdminAuthMode(process.env);
        const aiCfg = resolveAiProviderConfig(process.env);
        const oauthEnabled = Boolean(
          (process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET) ||
            (process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET)
        );
        log.info('server_listening', {
          host,
          port,
          authMode: cfg.authMode,
          adminAuthMode: adminMode,
          oauthConfigured: oauthEnabled,
          aiProvider: aiCfg.activeProvider,
          cloudAiAvailable: aiCfg.cloudAvailable,
          dbMode,
        });
      });
    })
    .catch((err) => {
      log.error('startup_failed', { error: err });
      process.exit(1);
    });
}
