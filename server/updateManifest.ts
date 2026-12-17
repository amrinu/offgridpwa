import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPolicySectionActiveForRag } from '../src/data/knowledgePack';
import type {
  AdminGovernanceConfig,
  BrandingConfig,
  PolicySection,
  PwaChangelogEntry,
  PwaUpdateManifest,
  ReleaseBumpType,
  TopicCategory,
} from '../src/types';
import type { CorpusPackStreamer } from './corpusStreamer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = fs.existsSync(path.resolve(__dirname, '../../package.json'))
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '..');

export interface SystemReleaseInfo {
  version: string;
  buildId: string;
  releaseType: ReleaseBumpType;
  releasedAt: string;
  title: string;
  summary: string;
  highlights: string[];
}

export function loadBaselineSystemRelease(): {
  release: SystemReleaseInfo;
  seedChangelog: PwaChangelogEntry[];
} {
  const candidates = [
    path.join(ROOT_DIR, 'dist', 'client', 'version.json'),
    path.join(ROOT_DIR, 'public', 'version.json'),
  ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
      const version = typeof raw.version === 'string' ? raw.version : '1.0.0';
      const buildId = typeof raw.buildId === 'string' ? raw.buildId : `v1-${version}`;
      const releaseType = (
        ['initial', 'patch', 'minor', 'major'].includes(String(raw.releaseType))
          ? raw.releaseType
          : 'initial'
      ) as ReleaseBumpType;
      const releasedAt =
        typeof raw.releasedAt === 'string' ? raw.releasedAt : new Date().toISOString();
      const title =
        typeof raw.title === 'string'
          ? raw.title
          : `v${version} — OffgridPWA Offline Policy & Operations Assistant`;
      const summary =
        typeof raw.summary === 'string'
          ? raw.summary
          : 'Universal offline-first policy assistant PWA with pluggable Knowledge Packs, on-device Gemma 3, pluggable AI/Auth/PostgreSQL, and live Admin Studio.';
      const highlights = Array.isArray(raw.highlights)
        ? raw.highlights.map((h) => String(h))
        : [summary];

      const rawLog = Array.isArray(raw.changelog) ? raw.changelog : [];
      const seedChangelog: PwaChangelogEntry[] = rawLog.map((item, idx) => {
        const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          id: `sys-seed-${idx}`,
          revision: Math.max(1, rawLog.length - idx),
          version: typeof rec.version === 'string' ? rec.version : version,
          releaseType: (rec.releaseType as ReleaseBumpType) || 'initial',
          plane: 'system',
          timestamp: typeof rec.releasedAt === 'string' ? rec.releasedAt : releasedAt,
          title: typeof rec.title === 'string' ? rec.title : title,
          summary: typeof rec.summary === 'string' ? rec.summary : summary,
          highlights: Array.isArray(rec.highlights)
            ? rec.highlights.map((h) => String(h))
            : undefined,
          affectedItems: [`App v${typeof rec.version === 'string' ? rec.version : version}`],
        };
      });

      return {
        release: {
          version,
          buildId,
          releaseType,
          releasedAt,
          title,
          summary,
          highlights,
        },
        seedChangelog: seedChangelog.length > 0 ? seedChangelog : createInitialChangelog(version),
      };
    } catch {
      // Try next candidate
    }
  }

  return {
    release: {
      version: '1.0.0',
      buildId: 'v1-1.0.0',
      releaseType: 'initial',
      releasedAt: new Date().toISOString(),
      title: 'v1.0.0 — OffgridPWA Open-Source Release',
      summary:
        'Offline-ready policy & operations assistant PWA with pluggable Knowledge Packs, on-device Gemma 3, multi-provider Cloud AI, OIDC/OAuth/IAP auth, and PostgreSQL persistence.',
      highlights: [
        'Pluggable Knowledge Packs & dynamic topic categories for any organization globally',
        'On-device Gemma 3 WebGPU/WASM + optional Gemini API, Vertex AI, or OpenAI-compatible cloud AI',
      ],
    },
    seedChangelog: createInitialChangelog('1.0.0'),
  };
}

export function bumpSemverString(current: string, bumpType: ReleaseBumpType): string {
  const [maj = 1, min = 0, pat = 0] = current
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number(n) || 0);
  if (bumpType === 'major') return `${maj + 1}.0.0`;
  if (bumpType === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function computeKbHash(
  sections: PolicySection[],
  config: AdminGovernanceConfig,
  categories: TopicCategory[] = []
): string {
  const canonical = JSON.stringify({
    categories: categories.map((c) => ({
      id: c.id,
      label: c.label,
      shortLabel: c.shortLabel,
    })),
    sections: sections.map((s) => ({
      id: s.id,
      category: s.category,
      enabled: s.enabled !== false,
      policyStatus: s.policyStatus ?? 'active',
      supersededBy: s.supersededBy ?? '',
      supersedes: s.supersedes ?? [],
      effectiveDate: s.effectiveDate,
      documentCode: s.documentCode,
      sectionCode: s.sectionCode,
      sectionTitle: s.sectionTitle,
      summary: s.summary,
      keyRules: s.keyRules,
      verbatimClauses: s.verbatimClauses ?? [],
      searchKeywords: s.searchKeywords,
      fullMarkdown: s.fullMarkdown,
    })),
    config: {
      defaultRoutingMode: config.defaultRoutingMode,
      guardrailMode: config.guardrailMode,
      offTopicTokenCap: config.offTopicTokenCap,
      organizationBanner: config.organizationBanner,
      customPersonaNote: config.customPersonaNote || '',
    },
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function computeBrandingHash(branding: BrandingConfig): string {
  const canonical = JSON.stringify({
    appName: branding.appName,
    organizationName: branding.organizationName,
    welcomeHeadline: branding.welcomeHeadline,
    welcomeSubtitle: branding.welcomeSubtitle,
    primaryColor: branding.primaryColor,
    defaultTheme: branding.defaultTheme,
    logoDataUrl: branding.logoDataUrl || '',
    broadcastBanner: branding.broadcastBanner,
    footerDisclaimer: branding.footerDisclaimer,
    starterPrompts: branding.starterPrompts,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function createInitialChangelog(version = '1.0.0'): PwaChangelogEntry[] {
  return [
    {
      id: 'rel-init-v1-0-0',
      revision: 1,
      version,
      releaseType: 'initial',
      plane: 'system',
      timestamp: new Date().toISOString(),
      title: `v${version} — OffgridPWA Universal Open-Source Release`,
      summary:
        'Offline-ready policy & operations assistant PWA with pluggable Knowledge Packs, global language support, on-device Gemma 3, and live Admin Console.',
      highlights: [
        'Pluggable Knowledge Packs with dynamic categories and active vs. superseded policy lifecycle',
        'Supports offline-only mode, Gemini API, Vertex AI, and OpenAI-compatible AI endpoints',
        'Supports local dev, Google OAuth / Generic OIDC, Cloud IAP, and PostgreSQL persistence',
      ],
      affectedItems: [`App Shell v${version}`, 'Knowledge Pack Baseline', 'Branding Rev #1'],
    },
  ];
}

export function buildFivePlaneUpdateManifest(params: {
  systemRelease: SystemReleaseInfo;
  kbRevision: number;
  categories: TopicCategory[];
  sections: PolicySection[];
  config: AdminGovernanceConfig;
  branding: BrandingConfig;
  shardRevisions: Record<number, number>;
  changelog: PwaChangelogEntry[];
  packStreamer: CorpusPackStreamer;
}): PwaUpdateManifest {
  const {
    systemRelease,
    kbRevision,
    categories,
    sections,
    config,
    branding,
    shardRevisions,
    changelog,
    packStreamer,
  } = params;
  const kbHash = computeKbHash(sections, config, categories);
  const brandingHash = computeBrandingHash(branding);
  const kbManifest = packStreamer.buildKbManifest(shardRevisions);
  const maxShardRev = Math.max(1, ...Object.values(shardRevisions));

  return {
    generatedAt: new Date().toISOString(),
    shell: {
      appVersion: systemRelease.version,
      buildId: systemRelease.buildId,
      releaseType: systemRelease.releaseType,
      releasedAt: systemRelease.releasedAt,
      title: systemRelease.title,
      summary: systemRelease.summary,
      highlights: systemRelease.highlights,
      channel: 'production',
      notes:
        'App Shell updates maintain 2-build atomic history and preserve saved on-device Gemma 3 weights & offline Knowledge Pack shards.',
    },
    kb: {
      revision: kbRevision,
      hash: kbHash,
      corpusVersion: config.corpusVersion,
      enabledSections: sections.filter(isPolicySectionActiveForRag).length,
      customSections: sections.filter((s) => Boolean(s.isCustom)).length,
      offTopicTokenCap: config.offTopicTokenCap,
      updatedAt: config.updatedAt,
    },
    branding: {
      revision: branding.revision,
      hash: brandingHash,
      appName: branding.appName,
      organizationName: branding.organizationName,
      primaryColor: branding.primaryColor,
      defaultTheme: branding.defaultTheme,
      hasCustomLogo: Boolean(branding.logoDataUrl),
      updatedAt: branding.updatedAt,
    },
    vault: {
      vaultVersion: `${packStreamer.packVersion}-r${maxShardRev}`,
      fastPackBytes: packStreamer.fastPackBytes,
      shardBytes: packStreamer.avgShardBytes,
      shardCount: packStreamer.shardCount,
      shards: kbManifest.shards.map((s) => ({
        shardId: s.shardId,
        categoryId: s.categoryId,
        title: s.title,
        shortLabel: s.shortLabel,
        coverageSummary: s.coverageSummary,
        revision: s.revision ?? shardRevisions[s.shardId] ?? 1,
        sha256Prefix: s.sha256Prefix ?? '',
        byteLength: s.byteLength,
      })),
    },
    model: {
      modelId: 'gemma-3-1b-it-ONNX',
      dtype: 'q4',
      revision: '1.0-q4-opfs',
      approxBytes: 859_106_816,
    },
    changelog: changelog.slice(0, 40),
  };
}

export interface SseUpdateBroadcaster {
  attachClient: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    initialManifest: PwaUpdateManifest,
    options?: { isAdmin?: boolean; principal?: string }
  ) => boolean;
  broadcastManifest: (manifest: PwaUpdateManifest) => void;
  broadcastTelemetryUpdate: (meta?: { updatedAt?: string }) => void;
  revokeAdminForPrincipal: (principalEmail: string) => void;
  closeAll: () => void;
  getClientCount: () => number;
}

export function createSseUpdateBroadcaster(opts?: {
  maxTotalClients?: number;
  maxClientsPerPrincipal?: number;
}): SseUpdateBroadcaster {
  const maxTotal = opts?.maxTotalClients ?? 256;
  const maxPerPrincipal = opts?.maxClientsPerPrincipal ?? 8;
  const clients = new Map<http.ServerResponse, { isAdmin: boolean; principal: string }>();

  const safeWrite = (res: http.ServerResponse, chunk: string) => {
    if (res.destroyed || res.writableEnded) {
      clients.delete(res);
      return;
    }
    try {
      res.write(chunk);
    } catch {
      clients.delete(res);
      try {
        res.destroy();
      } catch {
        // Ignore
      }
    }
  };

  const keepaliveTimer = setInterval(() => {
    for (const res of Array.from(clients.keys())) {
      safeWrite(res, ':keepalive\n\n');
    }
  }, 15_000);
  keepaliveTimer.unref();

  const writeManifestFrame = (res: http.ServerResponse, manifest: PwaUpdateManifest) => {
    safeWrite(res, `event: manifest\ndata: ${JSON.stringify(manifest)}\n\n`);
  };

  const writeTelemetryFrame = (res: http.ServerResponse, payload: { updatedAt: string }) => {
    safeWrite(res, `event: telemetry_updated\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  return {
    attachClient: (req, res, initialManifest, options) => {
      const principal = (options?.principal || req.socket?.remoteAddress || 'anon')
        .trim()
        .toLowerCase();
      if (clients.size >= maxTotal) {
        return false;
      }
      let principalCount = 0;
      for (const info of clients.values()) {
        if (info.principal === principal) principalCount += 1;
      }
      if (principalCount >= maxPerPrincipal) {
        return false;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      clients.set(res, { isAdmin: Boolean(options?.isAdmin), principal });
      writeManifestFrame(res, initialManifest);

      const cleanup = () => {
        clients.delete(res);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return true;
    },
    broadcastManifest: (manifest) => {
      for (const res of Array.from(clients.keys())) {
        writeManifestFrame(res, manifest);
      }
    },
    broadcastTelemetryUpdate: (meta) => {
      const payload = { updatedAt: meta?.updatedAt || new Date().toISOString() };
      for (const [res, info] of Array.from(clients.entries())) {
        if (!info.isAdmin) continue;
        writeTelemetryFrame(res, payload);
      }
    },
    revokeAdminForPrincipal: (principalEmail) => {
      const target = principalEmail.trim().toLowerCase();
      if (!target) return;
      for (const [res, info] of clients.entries()) {
        if (info.principal === target && info.isAdmin) {
          clients.set(res, { ...info, isAdmin: false });
        }
      }
    },
    closeAll: () => {
      clearInterval(keepaliveTimer);
      for (const res of Array.from(clients.keys())) {
        try {
          res.end();
        } catch {
          // Ignore
        }
      }
      clients.clear();
    },
    getClientCount: () => clients.size,
  };
}
