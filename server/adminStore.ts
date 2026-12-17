import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  DEFAULT_TOPIC_CATEGORIES,
  getCategoryLabel,
  getCategoryShortLabel,
  isPolicySectionActiveForRag,
  resolveValidSectionCategory,
  slugifyCategoryId,
} from '../src/data/knowledgePack';
import {
  createDefaultBrandingConfig,
  createDefaultStarterPrompts,
  normalizeHexColor,
  validateAndSanitizeLogoDataUrl,
} from '../src/lib/brandTheme';
import { extractPdfTextFromBytes } from '../src/lib/pdfTextExtractor';
import type {
  AdminBackupPayload,
  AdminConsoleState,
  AdminGovernanceConfig,
  AdminSessionInfo,
  AiProviderStatus,
  BrandingConfig,
  FeedbackReviewStatus,
  GuardrailMode,
  PolicySection,
  PolicyStatus,
  PwaChangelogEntry,
  PwaUpdateManifest,
  ReleaseBumpType,
  StarterPromptItem,
  TelemetryExecutionMode,
  TelemetryQueryFilters,
  ThemeMode,
  TopicCategory,
} from '../src/types';
import { roleHasCapability, type AdminCapability } from './adminAuth';
import { createCorpusPackStreamer, type CorpusPackStreamer } from './corpusStreamer';
import type { DocumentConverterService } from './documentConverter';
import { loadKnowledgePack, type LoadedKnowledgePack } from './packLoader';
import { defaultLogger } from './logger';
import type { RbacStore } from './rbacStore';
import { parseSafeJson, writeFileAtomicPrivate } from './safeJson';
import { VALID_REVIEW_STATUSES, type TelemetryStore } from './telemetryStore';
import {
  buildFivePlaneUpdateManifest,
  bumpSemverString,
  computeBrandingHash,
  computeKbHash,
  loadBaselineSystemRelease,
  type SystemReleaseInfo,
} from './updateManifest';

const MAX_ADMIN_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_CONVERT_BODY_BYTES = 15 * 1024 * 1024; // 15 MiB wrapper for <= 10 MiB binary OCR payloads

export function createDefaultGovernanceConfig(
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES,
  packVersion = '2026.1.0'
): AdminGovernanceConfig {
  return {
    corpusVersion: packVersion,
    organizationBanner: '',
    defaultRoutingMode: 'hybrid-auto',
    guardrailMode: 'warm-smart-pivot',
    offTopicTokenCap: 75,
    allowedDomainTags: categories.map((c) => c.label).slice(0, 12),
    customPersonaNote: '',
    updatedAt: new Date().toISOString(),
  };
}

function cloneSections(source: PolicySection[]): PolicySection[] {
  return source.map((s) => ({
    ...s,
    policyStatus: s.policyStatus ?? 'active',
    ...(s.supersededBy ? { supersededBy: s.supersededBy } : {}),
    ...(s.supersedes ? { supersedes: [...s.supersedes] } : {}),
    ...(s.verbatimClauses ? { verbatimClauses: [...s.verbatimClauses] } : {}),
    keyRules: [...s.keyRules],
    fieldChecklist: [...s.fieldChecklist],
    exceptionsAndEdgeCases: [...s.exceptionsAndEdgeCases],
    searchKeywords: [...s.searchKeywords],
    enabled: s.enabled !== false,
    isCustom: Boolean(s.isCustom),
  }));
}

function cloneCategories(source: TopicCategory[]): TopicCategory[] {
  return source.map((c) => ({
    ...c,
    keywords: c.keywords ? [...c.keywords] : [],
    followUpPrompts: c.followUpPrompts ? [...c.followUpPrompts] : [],
  }));
}

function normalizePolicyStatus(raw: unknown, fallback: PolicyStatus = 'active'): PolicyStatus {
  if (raw === 'active' || raw === 'superseded' || raw === 'draft') {
    return raw;
  }
  return fallback;
}

function normalizeGuardrailMode(
  raw: unknown,
  fallback: GuardrailMode = 'warm-smart-pivot'
): GuardrailMode {
  if (raw === 'warm-smart-pivot' || raw === 'strict-refusal' || raw === 'open') {
    return raw;
  }
  return fallback;
}

function parseSupersedesList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(
        raw
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
          .slice(0, 20)
      )
    );
  }
  if (typeof raw === 'string' && raw.trim()) {
    return Array.from(
      new Set(
        raw
          .split(/[,;\n]+/)
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 20)
      )
    );
  }
  return [];
}

function slugifyId(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || `custom-policy-${Date.now()}`;
}

function extractAutoKeywords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        !/^(the|and|for|with|from|that|this|under|shall|must|para|como|pour|yang)$/i.test(w)
    );
  return Array.from(new Set(words)).slice(0, 18);
}

function parseBulletLines(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean)
      .slice(0, 12);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+\.)\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  return [];
}

function sanitizeStarterPrompts(
  raw: unknown,
  fallback: StarterPromptItem[],
  categories: TopicCategory[]
): StarterPromptItem[] {
  if (!Array.isArray(raw)) return fallback;
  const cleaned: StarterPromptItem[] = [];
  for (let i = 0; i < Math.min(4, raw.length); i += 1) {
    const rec = raw[i];
    if (!rec || typeof rec !== 'object') continue;
    const obj = rec as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 96) : '';
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim().slice(0, 320) : '';
    if (!title || !prompt) continue;
    const category = resolveValidSectionCategory(obj.category, categories);
    const language =
      typeof obj.language === 'string' && obj.language.trim()
        ? obj.language.trim().slice(0, 28)
        : 'English';
    cleaned.push({
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? slugifyId(obj.id)
          : `starter-custom-${i + 1}`,
      category,
      badge:
        typeof obj.badge === 'string' && obj.badge.trim()
          ? obj.badge.trim().slice(0, 48)
          : getCategoryShortLabel(category, categories),
      title,
      language,
      prompt,
    });
  }
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeCategoriesInput(raw: unknown): TopicCategory[] {
  if (!Array.isArray(raw)) {
    throw Object.assign(new Error('Categories payload must be an array'), { statusCode: 400 });
  }
  const seen = new Set<string>();
  const out: TopicCategory[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label =
      typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim().slice(0, 80) : '';
    const id = slugifyCategoryId(
      typeof rec.id === 'string' && rec.id.trim() ? rec.id : label
    );
    if (!id || id === 'all' || !label || seen.has(id)) continue;
    seen.add(id);
    const shortLabel =
      typeof rec.shortLabel === 'string' && rec.shortLabel.trim()
        ? rec.shortLabel.trim().slice(0, 32)
        : label.slice(0, 24);
    const description =
      typeof rec.description === 'string' ? rec.description.trim().slice(0, 220) : '';
    const keywords = Array.isArray(rec.keywords)
      ? rec.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 24)
      : typeof rec.keywords === 'string'
        ? rec.keywords
            .split(/[,;\n]+/)
            .map((k) => k.trim().toLowerCase())
            .filter(Boolean)
            .slice(0, 24)
        : [];
    const followUpPrompts = Array.isArray(rec.followUpPrompts)
      ? rec.followUpPrompts.map((p) => String(p).trim().slice(0, 200)).filter(Boolean).slice(0, 4)
      : [];
    out.push({ id, label, shortLabel, description, keywords, followUpPrompts });
  }
  if (out.length === 0) {
    throw Object.assign(new Error('At least one valid topic category is required.'), {
      statusCode: 400,
    });
  }
  return out;
}

export function buildPolicySectionFromInput(
  raw: Record<string, unknown>,
  existingIds: Set<string>,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): PolicySection {
  const category = resolveValidSectionCategory(raw.category, categories);
  const rawMarkdown = typeof raw.fullMarkdown === 'string' ? raw.fullMarkdown.trim() : '';
  const headingMatch = rawMarkdown.match(/^#{1,3}\s+(.+)$/m);

  const sectionTitle =
    (typeof raw.sectionTitle === 'string' && raw.sectionTitle.trim()) ||
    (headingMatch ? headingMatch[1].trim() : '') ||
    'Custom Policy Guide';

  const documentCode =
    (typeof raw.documentCode === 'string' && raw.documentCode.trim()) ||
    'CUSTOM-DOC';

  const sectionCode =
    (typeof raw.sectionCode === 'string' && raw.sectionCode.trim()) || 'Sec. 1';

  const documentTitle =
    (typeof raw.documentTitle === 'string' && raw.documentTitle.trim()) ||
    `${documentCode} — ${sectionTitle}`;

  let keyRules = parseBulletLines(raw.keyRules);
  if (keyRules.length === 0 && rawMarkdown) {
    const mdBullets = rawMarkdown
      .split(/\r?\n/)
      .filter((l) => /^\s*(?:[-*]|\d+\.)\s+/.test(l))
      .map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim())
      .filter(Boolean);
    keyRules = mdBullets.slice(0, 8);
  }

  const firstParagraph = rawMarkdown
    .split(/\r?\n\r?\n/)
    .map((b) => b.replace(/^#+\s+.+$/gm, '').trim())
    .find((b) => b.length > 15);

  const summary =
    (typeof raw.summary === 'string' && raw.summary.trim()) ||
    firstParagraph ||
    keyRules[0] ||
    sectionTitle;

  if (keyRules.length === 0) {
    keyRules = [summary];
  }

  const fieldChecklist = parseBulletLines(raw.fieldChecklist);
  const exceptionsAndEdgeCases = parseBulletLines(raw.exceptionsAndEdgeCases);
  const verbatimClauses = parseBulletLines(raw.verbatimClauses).slice(0, 8);
  const policyStatus = normalizePolicyStatus(raw.policyStatus, 'active');
  const supersedes = parseSupersedesList(raw.supersedes);
  const supersededBy =
    typeof raw.supersededBy === 'string' && raw.supersededBy.trim()
      ? raw.supersededBy.trim().slice(0, 140)
      : undefined;

  let searchKeywords: string[] = [];
  const rawKw = raw.searchKeywords;
  if (Array.isArray(rawKw)) {
    searchKeywords = rawKw.map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  } else if (typeof rawKw === 'string' && rawKw.trim()) {
    searchKeywords = rawKw
      .split(/[,;\n]+/)
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
  }
  if (searchKeywords.length === 0) {
    searchKeywords = extractAutoKeywords(`${documentCode} ${sectionTitle} ${summary}`);
  }

  const fullMarkdown =
    rawMarkdown ||
    [
      `### ${documentCode} (${sectionCode}) — ${sectionTitle}`,
      '',
      summary,
      '',
      '#### Controlling Operational Rules',
      ...keyRules.map((r) => `- ${r}`),
    ].join('\n');

  let candidateId =
    typeof raw.id === 'string' && raw.id.trim()
      ? slugifyId(raw.id)
      : slugifyId(`${category}-${documentCode}-${sectionTitle}`);
  if (existingIds.has(candidateId)) {
    candidateId = `${candidateId}-${Date.now().toString(36).slice(-4)}`;
  }

  return {
    id: candidateId,
    category,
    categoryLabel: getCategoryLabel(category, categories),
    documentCode: documentCode.slice(0, 140),
    documentTitle: documentTitle.slice(0, 180),
    sectionCode: sectionCode.slice(0, 80),
    sectionTitle: sectionTitle.slice(0, 180),
    effectiveDate:
      (typeof raw.effectiveDate === 'string' && raw.effectiveDate.trim()) ||
      new Date().toISOString().slice(0, 10),
    policyStatus,
    ...(supersededBy ? { supersededBy } : {}),
    ...(supersedes.length > 0 ? { supersedes } : {}),
    ...(verbatimClauses.length > 0 ? { verbatimClauses } : {}),
    summary: summary.slice(0, 900),
    keyRules,
    fieldChecklist:
      fieldChecklist.length > 0
        ? fieldChecklist
        : ['Verify applicable requirements and log the policy reference code in the case record.'],
    exceptionsAndEdgeCases,
    searchKeywords: searchKeywords.slice(0, 24),
    fullMarkdown: fullMarkdown.slice(0, 16_000),
    enabled: raw.enabled !== false,
    isCustom: true,
    updatedAt: new Date().toISOString(),
  };
}

export interface PersistedAdminSnapshot {
  schemaVersion: 1;
  revision: number;
  systemRelease: SystemReleaseInfo;
  categories: TopicCategory[];
  sections: PolicySection[];
  config: AdminGovernanceConfig;
  branding: BrandingConfig;
  shardRevisions: Record<number, number>;
  changelog: PwaChangelogEntry[];
}

export interface AdminKnowledgeStore {
  getRevision: () => number;
  getBrandingRevision: () => number;
  getSystemRelease: () => SystemReleaseInfo;
  getCategories: () => TopicCategory[];
  getAllSections: () => PolicySection[];
  getActiveSections: () => PolicySection[];
  getConfig: () => AdminGovernanceConfig;
  getBranding: () => BrandingConfig;
  getShardRevision: (shardId: number) => number;
  getShardRevisions: () => Record<number, number>;
  buildUpdateManifest: () => PwaUpdateManifest;
  buildConsoleState: (auth: AdminSessionInfo) => AdminConsoleState;
  buildWorkspaceState: (auth: AdminSessionInfo) => AdminConsoleState;
  createSection: (raw: Record<string, unknown>) => PolicySection;
  updateSection: (id: string, patch: Record<string, unknown>) => PolicySection | null;
  deleteSection: (id: string) => boolean;
  updateCategories: (rawCategories: unknown) => TopicCategory[];
  updateConfig: (patch: Record<string, unknown>) => AdminGovernanceConfig;
  updateBranding: (patch: Record<string, unknown>) => BrandingConfig;
  resetBranding: () => BrandingConfig;
  bumpShardRevision: (shardId: number) => number | null;
  publishSystemRelease: (raw: Record<string, unknown>) => SystemReleaseInfo;
  exportBackup: () => AdminBackupPayload;
  exportSnapshot: () => PersistedAdminSnapshot;
  applySnapshot: (parsed: Partial<PersistedAdminSnapshot> | null | undefined) => boolean;
  importBackup: (raw: Record<string, unknown>) => void;
  resetToFactory: () => void;
}

function compareSemver(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function createInitialShardRevisions(shardCount: number): Record<number, number> {
  const map: Record<number, number> = {};
  for (let i = 0; i < shardCount; i++) map[i] = 1;
  return map;
}

export interface CreateAdminStoreOptions {
  stateFilePath?: string | null;
  initialSnapshot?: Partial<PersistedAdminSnapshot> | null;
  onSnapshotChanged?: (snapshot: PersistedAdminSnapshot) => void;
  knowledgePack?: LoadedKnowledgePack;
  packStreamer?: CorpusPackStreamer;
  aiProviderStatus?: AiProviderStatus;
}

export function createAdminKnowledgeStore(
  onManifestChanged?: (manifest: PwaUpdateManifest) => void,
  options: CreateAdminStoreOptions = {}
): AdminKnowledgeStore {
  const pack = options.knowledgePack ?? loadKnowledgePack();
  const packStreamer = options.packStreamer ?? createCorpusPackStreamer(pack);
  const aiProviderStatus = options.aiProviderStatus;
  const stateFilePath = options.stateFilePath ?? null;
  const baseline = loadBaselineSystemRelease();

  const buildInitialBranding = (): BrandingConfig => {
    const base = createDefaultBrandingConfig();
    if (pack.brandingOverrides) {
      return {
        ...base,
        ...(pack.brandingOverrides.appName ? { appName: pack.brandingOverrides.appName } : {}),
        ...(pack.brandingOverrides.organizationName
          ? { organizationName: pack.brandingOverrides.organizationName }
          : {}),
        ...(pack.brandingOverrides.welcomeHeadline
          ? { welcomeHeadline: pack.brandingOverrides.welcomeHeadline }
          : {}),
        ...(pack.brandingOverrides.welcomeSubtitle
          ? { welcomeSubtitle: pack.brandingOverrides.welcomeSubtitle }
          : {}),
        ...(pack.brandingOverrides.primaryColor
          ? { primaryColor: normalizeHexColor(pack.brandingOverrides.primaryColor) }
          : {}),
        ...(pack.starterPrompts && pack.starterPrompts.length > 0
          ? { starterPrompts: pack.starterPrompts.slice(0, 4) }
          : {}),
      };
    }
    if (pack.starterPrompts && pack.starterPrompts.length > 0) {
      return { ...base, starterPrompts: pack.starterPrompts.slice(0, 4) };
    }
    return base;
  };

  let systemRelease: SystemReleaseInfo = { ...baseline.release };
  let categories: TopicCategory[] = cloneCategories(pack.categories);
  let sections: PolicySection[] = cloneSections(pack.sections);
  let config: AdminGovernanceConfig = createDefaultGovernanceConfig(categories, pack.packVersion);
  let branding: BrandingConfig = buildInitialBranding();
  let revision = 1;
  let shardRevisions: Record<number, number> = createInitialShardRevisions(packStreamer.shardCount);
  let changelog: PwaChangelogEntry[] = [...baseline.seedChangelog];

  function hydrateSnapshot(parsed: Partial<PersistedAdminSnapshot> | null | undefined): boolean {
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      !Array.isArray(parsed.sections) ||
      parsed.sections.length === 0
    ) {
      return false;
    }
    if (Array.isArray(parsed.categories) && parsed.categories.length > 0) {
      try {
        categories = sanitizeCategoriesInput(parsed.categories);
      } catch {
        categories = cloneCategories(pack.categories);
      }
    }
    sections = parsed.sections;
    if (parsed.config && typeof parsed.config === 'object') {
      config = { ...config, ...parsed.config };
    }
    if (parsed.branding && typeof parsed.branding === 'object') {
      branding = {
        ...branding,
        ...parsed.branding,
        primaryColor: normalizeHexColor(parsed.branding.primaryColor),
        starterPrompts: sanitizeStarterPrompts(
          parsed.branding.starterPrompts,
          createDefaultStarterPrompts(),
          categories
        ),
      };
    }
    if (typeof parsed.revision === 'number' && parsed.revision >= 1) {
      revision = parsed.revision;
    }
    if (parsed.shardRevisions && typeof parsed.shardRevisions === 'object') {
      shardRevisions = { ...shardRevisions, ...parsed.shardRevisions };
    }
    if (Array.isArray(parsed.changelog) && parsed.changelog.length > 0) {
      changelog = parsed.changelog.slice(0, 50);
    }
    if (parsed.systemRelease && typeof parsed.systemRelease.version === 'string') {
      const verCmp = compareSemver(parsed.systemRelease.version, baseline.release.version);
      if (
        verCmp > 0 ||
        (verCmp === 0 && parsed.systemRelease.buildId === baseline.release.buildId)
      ) {
        systemRelease = { ...baseline.release, ...parsed.systemRelease };
      }
    }
    return true;
  }

  function buildSnapshot(): PersistedAdminSnapshot {
    return {
      schemaVersion: 1,
      revision,
      systemRelease,
      categories,
      sections,
      config,
      branding,
      shardRevisions,
      changelog: changelog.slice(0, 50),
    };
  }

  if (options.initialSnapshot) {
    hydrateSnapshot(options.initialSnapshot);
  } else if (stateFilePath) {
    try {
      if (fs.existsSync(stateFilePath)) {
        const parsed = parseSafeJson(
          fs.readFileSync(stateFilePath, 'utf8')
        ) as Partial<PersistedAdminSnapshot>;
        hydrateSnapshot(parsed);
      }
    } catch {
      // Ignore corrupt persisted file and boot cleanly on factory baseline
    }
  }

  function persistSnapshotToDisk(): void {
    const snapshot = buildSnapshot();
    if (options.onSnapshotChanged) {
      options.onSnapshotChanged(snapshot);
    }
    if (!stateFilePath) return;
    try {
      writeFileAtomicPrivate(stateFilePath, JSON.stringify(snapshot, null, 2));
    } catch {
      // Non-fatal in read-only test contexts
    }
  }

  function currentManifest(): PwaUpdateManifest {
    return buildFivePlaneUpdateManifest({
      systemRelease,
      kbRevision: revision,
      categories,
      sections,
      config,
      branding,
      shardRevisions,
      changelog,
      packStreamer,
    });
  }

  function notifyClients(): void {
    persistSnapshotToDisk();
    if (onManifestChanged) {
      onManifestChanged(currentManifest());
    }
  }

  function recordChange(
    plane: PwaChangelogEntry['plane'],
    title: string,
    summary: string,
    affectedItems: string[],
    extra?: { version?: string; releaseType?: ReleaseBumpType; highlights?: string[] }
  ): void {
    revision += 1;
    config = {
      ...config,
      corpusVersion: `${pack.packVersion}-r${revision}`,
      updatedAt: new Date().toISOString(),
    };
    changelog = [
      {
        id: `chg-${revision}-${Date.now().toString(36).slice(-4)}`,
        revision,
        version: extra?.version ?? systemRelease.version,
        releaseType: extra?.releaseType,
        plane,
        timestamp: config.updatedAt,
        title,
        summary,
        highlights: extra?.highlights,
        affectedItems,
      },
      ...changelog,
    ].slice(0, 50);
    notifyClients();
  }

  function applySupersessionTargets(
    sourceId: string,
    newDocumentCode: string,
    targetRefs: string[]
  ): string[] {
    if (!targetRefs || targetRefs.length === 0) return [];
    const targetLower = new Set(targetRefs.map((t) => t.trim().toLowerCase()));
    const supersededCodes: string[] = [];
    const nowIso = new Date().toISOString();
    sections = sections.map((sec) => {
      if (sec.id === sourceId) return sec;
      const matchesId = targetLower.has(sec.id.toLowerCase());
      const matchesCode = targetLower.has(sec.documentCode.trim().toLowerCase());
      if (!matchesId && !matchesCode) return sec;
      supersededCodes.push(sec.documentCode);
      return {
        ...sec,
        policyStatus: 'superseded',
        supersededBy: newDocumentCode,
        updatedAt: nowIso,
      };
    });
    return supersededCodes;
  }

  return {
    getRevision: () => revision,
    getBrandingRevision: () => branding.revision,
    getSystemRelease: () => systemRelease,
    getCategories: () => categories,
    getAllSections: () => sections,
    getActiveSections: () => sections.filter(isPolicySectionActiveForRag),
    getConfig: () => config,
    getBranding: () => branding,
    getShardRevision: (shardId: number) => shardRevisions[shardId] ?? 1,
    getShardRevisions: () => ({ ...shardRevisions }),
    buildUpdateManifest: currentManifest,
    exportSnapshot: buildSnapshot,
    applySnapshot: hydrateSnapshot,
    buildWorkspaceState: (auth: AdminSessionInfo): AdminConsoleState => {
      const visibleSections = auth.authenticated
        ? sections
        : sections.filter(isPolicySectionActiveForRag);
      return {
        auth,
        ...(aiProviderStatus ? { aiProvider: aiProviderStatus } : {}),
        config,
        branding,
        categories,
        sections: visibleSections,
        kbRevision: revision,
        kbHash: computeKbHash(sections, config, categories),
        brandingRevision: branding.revision,
        brandingHash: computeBrandingHash(branding),
        shardRevisions: { ...shardRevisions },
        changelog: changelog.slice(0, 30),
        stats: {
          totalSections: visibleSections.length,
          enabledSections: sections.filter(isPolicySectionActiveForRag).length,
          supersededSections: auth.authenticated
            ? sections.filter((s) => s.policyStatus === 'superseded').length
            : 0,
          customSections: auth.authenticated
            ? sections.filter((s) => Boolean(s.isCustom)).length
            : 0,
          fastPackBytes: packStreamer.fastPackBytes,
          totalVaultShardBytes: packStreamer.baselineTotalVaultBytes,
          shardCount: packStreamer.shardCount,
        },
      };
    },
    buildConsoleState: (auth: AdminSessionInfo): AdminConsoleState => ({
      auth,
      ...(aiProviderStatus ? { aiProvider: aiProviderStatus } : {}),
      config,
      branding,
      categories,
      sections,
      kbRevision: revision,
      kbHash: computeKbHash(sections, config, categories),
      brandingRevision: branding.revision,
      brandingHash: computeBrandingHash(branding),
      shardRevisions: { ...shardRevisions },
      changelog: changelog.slice(0, 30),
      stats: {
        totalSections: sections.length,
        enabledSections: sections.filter(isPolicySectionActiveForRag).length,
        supersededSections: sections.filter((s) => s.policyStatus === 'superseded').length,
        customSections: sections.filter((s) => Boolean(s.isCustom)).length,
        fastPackBytes: packStreamer.fastPackBytes,
        totalVaultShardBytes: packStreamer.baselineTotalVaultBytes,
        shardCount: packStreamer.shardCount,
      },
    }),
    updateCategories: (rawCategories: unknown): TopicCategory[] => {
      const nextCats = sanitizeCategoriesInput(rawCategories);
      categories = nextCats;
      const fallbackCat = nextCats[0];
      const catById = new Map(nextCats.map((c) => [c.id, c]));
      // Keep section category labels aligned and re-home orphaned sections safely
      sections = sections.map((sec) => {
        const matched = catById.get(sec.category);
        if (matched) {
          return { ...sec, categoryLabel: matched.label };
        }
        return {
          ...sec,
          category: fallbackCat.id,
          categoryLabel: fallbackCat.label,
        };
      });
      // Re-home branding starter prompts pointing to removed categories
      branding = {
        ...branding,
        starterPrompts: branding.starterPrompts.map((sp) =>
          catById.has(sp.category) ? sp : { ...sp, category: fallbackCat.id }
        ),
      };
      recordChange(
        'kb',
        `Updated Topic Categories (${nextCats.length})`,
        `Active taxonomy: ${nextCats.map((c) => c.shortLabel).join(', ')}.`,
        nextCats.map((c) => c.label)
      );
      return categories;
    },
    createSection: (raw: Record<string, unknown>): PolicySection => {
      const ids = new Set(sections.map((s) => s.id));
      const created = buildPolicySectionFromInput(raw, ids, categories);
      sections = [created, ...sections];
      const supersededCodes =
        created.policyStatus !== 'draft' && created.supersedes?.length
          ? applySupersessionTargets(created.id, created.documentCode, created.supersedes)
          : [];
      const titleSuffix =
        supersededCodes.length > 0 ? ` (Superseded: ${supersededCodes.join(', ')})` : '';
      const summaryPrefix =
        supersededCodes.length > 0
          ? `Superseded ${supersededCodes.join(', ')} — excluded from active answers. `
          : '';
      recordChange(
        'kb',
        `Published ${created.documentCode}: ${created.sectionTitle}${titleSuffix}`,
        `${summaryPrefix}${created.summary}`.slice(0, 220),
        [
          `${created.documentCode} (${created.sectionCode})`,
          ...supersededCodes.map((code) => `SUPERSEDED: ${code}`),
        ]
      );
      return created;
    },
    updateSection: (id: string, patch: Record<string, unknown>): PolicySection | null => {
      const idx = sections.findIndex((s) => s.id === id);
      if (idx === -1) return null;
      const cur = sections[idx];

      const nextCategory =
        typeof patch.category === 'string' && patch.category.trim()
          ? resolveValidSectionCategory(patch.category, categories)
          : cur.category;

      const nextStatus =
        patch.policyStatus !== undefined
          ? normalizePolicyStatus(patch.policyStatus, cur.policyStatus ?? 'active')
          : (cur.policyStatus ?? 'active');

      const nextSupersedes =
        patch.supersedes !== undefined ? parseSupersedesList(patch.supersedes) : cur.supersedes;

      const nextSupersededBy =
        patch.supersededBy !== undefined
          ? typeof patch.supersededBy === 'string' && patch.supersededBy.trim()
            ? patch.supersededBy.trim().slice(0, 140)
            : undefined
          : nextStatus === 'active'
            ? undefined
            : cur.supersededBy;

      const nextVerbatimClauses =
        patch.verbatimClauses !== undefined
          ? parseBulletLines(patch.verbatimClauses).slice(0, 8)
          : cur.verbatimClauses;

      const parsedKeyRules =
        patch.keyRules !== undefined ? parseBulletLines(patch.keyRules) : null;
      const nextKeyRules =
        parsedKeyRules !== null
          ? parsedKeyRules.length > 0
            ? parsedKeyRules
            : cur.keyRules
          : cur.keyRules;

      const nextKeywords =
        patch.searchKeywords !== undefined
          ? (typeof patch.searchKeywords === 'string'
              ? patch.searchKeywords
                  .split(/[,;\n]+/)
                  .map((k) => k.trim().toLowerCase())
                  .filter(Boolean)
              : Array.isArray(patch.searchKeywords)
                ? patch.searchKeywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
                : cur.searchKeywords
            ).slice(0, 24)
          : cur.searchKeywords;

      const updated: PolicySection = {
        ...cur,
        category: nextCategory,
        categoryLabel: getCategoryLabel(nextCategory, categories),
        documentCode:
          typeof patch.documentCode === 'string' && patch.documentCode.trim()
            ? patch.documentCode.trim().slice(0, 140)
            : cur.documentCode,
        sectionCode:
          typeof patch.sectionCode === 'string' && patch.sectionCode.trim()
            ? patch.sectionCode.trim().slice(0, 80)
            : cur.sectionCode,
        sectionTitle:
          typeof patch.sectionTitle === 'string' && patch.sectionTitle.trim()
            ? patch.sectionTitle.trim().slice(0, 180)
            : cur.sectionTitle,
        effectiveDate:
          typeof patch.effectiveDate === 'string' && patch.effectiveDate.trim()
            ? patch.effectiveDate.trim().slice(0, 40)
            : cur.effectiveDate,
        policyStatus: nextStatus,
        supersededBy: nextSupersededBy,
        supersedes: nextSupersedes,
        verbatimClauses: nextVerbatimClauses,
        summary:
          typeof patch.summary === 'string' && patch.summary.trim()
            ? patch.summary.trim().slice(0, 900)
            : cur.summary,
        keyRules: nextKeyRules,
        fieldChecklist:
          patch.fieldChecklist !== undefined
            ? parseBulletLines(patch.fieldChecklist)
            : cur.fieldChecklist,
        exceptionsAndEdgeCases:
          patch.exceptionsAndEdgeCases !== undefined
            ? parseBulletLines(patch.exceptionsAndEdgeCases)
            : cur.exceptionsAndEdgeCases,
        searchKeywords: nextKeywords,
        fullMarkdown:
          typeof patch.fullMarkdown === 'string' && patch.fullMarkdown.trim()
            ? patch.fullMarkdown.trim().slice(0, 16_000)
            : cur.fullMarkdown,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
        updatedAt: new Date().toISOString(),
      };

      const next = [...sections];
      next[idx] = updated;
      sections = next;

      const supersededCodes =
        updated.policyStatus === 'active' && nextSupersedes && nextSupersedes.length > 0
          ? applySupersessionTargets(updated.id, updated.documentCode, nextSupersedes)
          : [];

      const actionVerb =
        typeof patch.enabled === 'boolean' && Object.keys(patch).length === 1
          ? updated.enabled !== false
            ? 'Re-enabled'
            : 'Muted'
          : updated.policyStatus === 'superseded' && cur.policyStatus !== 'superseded'
            ? 'Superseded'
            : 'Updated';

      const titleSuffix =
        supersededCodes.length > 0 ? ` (Superseded: ${supersededCodes.join(', ')})` : '';
      recordChange(
        'kb',
        `${actionVerb} ${updated.documentCode}: ${updated.sectionTitle}${titleSuffix}`,
        updated.summary.slice(0, 160),
        [
          `${updated.documentCode}`,
          ...supersededCodes.map((code) => `SUPERSEDED: ${code}`),
        ]
      );
      return updated;
    },
    deleteSection: (id: string): boolean => {
      const target = sections.find((s) => s.id === id);
      if (!target) return false;
      if (sections.length <= 1) {
        throw Object.assign(
          new Error('Cannot delete the last remaining policy guide. Add another policy first or reset to starter pack.'),
          { statusCode: 400 }
        );
      }
      sections = sections.filter((s) => s.id !== id);
      recordChange(
        'kb',
        `Removed Custom Policy: ${target.documentCode}`,
        `Deleted "${target.sectionTitle}" from active online and offline retrieval.`,
        [target.documentCode]
      );
      return true;
    },
    updateConfig: (patch: Record<string, unknown>): AdminGovernanceConfig => {
      const nextBanner =
        typeof patch.organizationBanner === 'string'
          ? patch.organizationBanner.trim().slice(0, 220)
          : config.organizationBanner;
      config = {
        ...config,
        organizationBanner: nextBanner,
        defaultRoutingMode:
          patch.defaultRoutingMode === 'local-only'
            ? 'local-only'
            : patch.defaultRoutingMode === 'hybrid-auto'
              ? 'hybrid-auto'
              : config.defaultRoutingMode,
        guardrailMode: normalizeGuardrailMode(patch.guardrailMode, config.guardrailMode),
        offTopicTokenCap:
          typeof patch.offTopicTokenCap === 'number'
            ? Math.max(35, Math.min(100, Math.round(patch.offTopicTokenCap)))
            : config.offTopicTokenCap,
        allowedDomainTags: Array.isArray(patch.allowedDomainTags)
          ? patch.allowedDomainTags
              .map((t) => String(t).trim())
              .filter(Boolean)
              .slice(0, 16)
          : config.allowedDomainTags,
        customPersonaNote:
          typeof patch.customPersonaNote === 'string'
            ? patch.customPersonaNote.trim().slice(0, 320)
            : config.customPersonaNote,
        updatedAt: new Date().toISOString(),
      };
      if (typeof patch.organizationBanner === 'string') {
        branding = {
          ...branding,
          broadcastBanner: nextBanner,
          updatedAt: config.updatedAt,
        };
      }
      recordChange(
        'config',
        'Updated Assistant Rules & Guardrail Policy',
        `Routing=${config.defaultRoutingMode}, Guardrail=${config.guardrailMode}, Cap<=${config.offTopicTokenCap} tok.`,
        ['Assistant Rules']
      );
      return config;
    },
    updateBranding: (patch: Record<string, unknown>): BrandingConfig => {
      const nextLogo =
        patch.logoDataUrl !== undefined
          ? validateAndSanitizeLogoDataUrl(patch.logoDataUrl)
          : branding.logoDataUrl;
      const nextTheme: ThemeMode =
        patch.defaultTheme === 'dark' ||
        patch.defaultTheme === 'light' ||
        patch.defaultTheme === 'system'
          ? patch.defaultTheme
          : branding.defaultTheme;
      const nextBanner =
        typeof patch.broadcastBanner === 'string'
          ? patch.broadcastBanner.trim().slice(0, 220)
          : branding.broadcastBanner;
      const nowIso = new Date().toISOString();

      branding = {
        appName:
          typeof patch.appName === 'string' && patch.appName.trim()
            ? patch.appName.trim().slice(0, 64)
            : branding.appName,
        organizationName:
          typeof patch.organizationName === 'string' && patch.organizationName.trim()
            ? patch.organizationName.trim().slice(0, 120)
            : branding.organizationName,
        welcomeHeadline:
          typeof patch.welcomeHeadline === 'string' && patch.welcomeHeadline.trim()
            ? patch.welcomeHeadline.trim().slice(0, 120)
            : branding.welcomeHeadline,
        welcomeSubtitle:
          typeof patch.welcomeSubtitle === 'string' && patch.welcomeSubtitle.trim()
            ? patch.welcomeSubtitle.trim().slice(0, 260)
            : branding.welcomeSubtitle,
        primaryColor:
          typeof patch.primaryColor === 'string'
            ? normalizeHexColor(patch.primaryColor, branding.primaryColor)
            : branding.primaryColor,
        defaultTheme: nextTheme,
        logoDataUrl: nextLogo,
        broadcastBanner: nextBanner,
        footerDisclaimer:
          typeof patch.footerDisclaimer === 'string'
            ? patch.footerDisclaimer.trim().slice(0, 220)
            : branding.footerDisclaimer,
        starterPrompts: sanitizeStarterPrompts(
          patch.starterPrompts,
          branding.starterPrompts,
          categories
        ),
        revision: branding.revision + 1,
        updatedAt: nowIso,
      };

      if (typeof patch.broadcastBanner === 'string') {
        config = {
          ...config,
          organizationBanner: nextBanner,
          updatedAt: nowIso,
        };
      }

      recordChange(
        'branding',
        `Updated Organization Branding (${branding.appName})`,
        `Applied accent ${branding.primaryColor}, theme=${branding.defaultTheme}${branding.logoDataUrl ? ', custom emblem active' : ''}.`,
        [`Branding Rev #${branding.revision}`, branding.appName],
        {
          highlights: [
            `App Identity: ${branding.appName} (${branding.organizationName})`,
            `WCAG AA Accent: ${branding.primaryColor} · Theme: ${branding.defaultTheme}`,
            'Hot-applied instantly across connected clients & persisted offline',
          ],
        }
      );
      return branding;
    },
    resetBranding: (): BrandingConfig => {
      const nextRev = branding.revision + 1;
      branding = {
        ...buildInitialBranding(),
        revision: nextRev,
        updatedAt: new Date().toISOString(),
      };
      config = { ...config, organizationBanner: '' };
      recordChange(
        'branding',
        'Restored Default OffgridPWA Branding',
        'Reset application identity, default accent (#173B75), emblem, and starter prompts.',
        [`Branding Rev #${branding.revision}`]
      );
      return branding;
    },
    bumpShardRevision: (shardId: number): number | null => {
      if (!Number.isInteger(shardId) || shardId < 0 || shardId >= packStreamer.shardCount) {
        return null;
      }
      const nextRev = (shardRevisions[shardId] ?? 1) + 1;
      shardRevisions = { ...shardRevisions, [shardId]: nextRev };
      recordChange(
        'vault',
        `Published Offline Topic Pack Update for Pack #${shardId + 1} (Rev #${nextRev})`,
        `Only shard-${String(shardId).padStart(2, '0')}.ogpack requires delta sync; other ${Math.max(0, packStreamer.shardCount - 1)} topic packs stay cached.`,
        [`shard-${String(shardId).padStart(2, '0')}.ogpack -> r${nextRev}`]
      );
      return nextRev;
    },
    publishSystemRelease: (raw: Record<string, unknown>): SystemReleaseInfo => {
      const bumpType: ReleaseBumpType =
        raw.releaseType === 'major' || raw.releaseType === 'minor' ? raw.releaseType : 'patch';
      const STRICT_SEMVER_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-zA-Z0-9.-]{1,24})?$/;
      let nextVersion: string;
      if (typeof raw.version === 'string' && raw.version.trim()) {
        const candidate = raw.version.trim();
        if (!STRICT_SEMVER_RE.test(candidate)) {
          throw Object.assign(
            new Error('Invalid semantic version format (expected X.Y.Z).'),
            { statusCode: 400 }
          );
        }
        nextVersion = candidate;
      } else {
        nextVersion = bumpSemverString(systemRelease.version, bumpType);
      }
      const nowIso = new Date().toISOString();
      const title =
        typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim().slice(0, 160)
          : `System Release v${nextVersion} — ${branding.appName}`;
      const summary =
        typeof raw.summary === 'string' && raw.summary.trim()
          ? raw.summary.trim().slice(0, 320)
          : `Application upgraded to v${nextVersion} while keeping saved offline models and policy packs intact.`;
      const highlights = parseBulletLines(raw.highlights);
      const finalHighlights =
        highlights.length > 0
          ? highlights
          : [summary, 'Preserves saved on-device Gemma 3 weights and offline topic packs'];

      systemRelease = {
        version: nextVersion,
        buildId: `v1-${nextVersion}-r${revision + 1}`,
        releaseType: bumpType,
        releasedAt: nowIso,
        title,
        summary,
        highlights: finalHighlights,
      };

      recordChange('system', title, summary, [`System v${nextVersion}`], {
        version: nextVersion,
        releaseType: bumpType,
        highlights: finalHighlights,
      });
      return systemRelease;
    },
    exportBackup: (): AdminBackupPayload => ({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      config: { ...config },
      branding: { ...branding },
      categories: cloneCategories(categories),
      sections: sections.map((s) => ({ ...s })),
      shardRevisions: { ...shardRevisions },
    }),
    importBackup: (raw: Record<string, unknown>): void => {
      if (!Array.isArray(raw.sections) || raw.sections.length === 0) {
        throw Object.assign(new Error('Backup payload must include a non-empty sections array'), {
          statusCode: 400,
        });
      }
      // Build and validate ALL next state locally before mutating store state atomically
      const nextCategories =
        Array.isArray(raw.categories) && raw.categories.length > 0
          ? sanitizeCategoriesInput(raw.categories)
          : categories;
      const nextIds = new Set<string>();
      const importedSections: PolicySection[] = [];
      for (const item of raw.sections.slice(0, 200)) {
        if (!item || typeof item !== 'object') continue;
        const built = buildPolicySectionFromInput(
          item as Record<string, unknown>,
          nextIds,
          nextCategories
        );
        const rec = item as Record<string, unknown>;
        built.isCustom = Boolean(rec.isCustom);
        nextIds.add(built.id);
        importedSections.push(built);
      }
      if (importedSections.length === 0) {
        throw Object.assign(new Error('No valid policy documents found in backup'), {
          statusCode: 400,
        });
      }

      let nextConfig = config;
      if (raw.config && typeof raw.config === 'object') {
        const cfg = raw.config as Record<string, unknown>;
        nextConfig = {
          ...config,
          organizationBanner:
            typeof cfg.organizationBanner === 'string'
              ? cfg.organizationBanner.slice(0, 220)
              : config.organizationBanner,
          defaultRoutingMode:
            cfg.defaultRoutingMode === 'local-only' ? 'local-only' : 'hybrid-auto',
          guardrailMode: normalizeGuardrailMode(cfg.guardrailMode, config.guardrailMode),
          offTopicTokenCap:
            typeof cfg.offTopicTokenCap === 'number'
              ? Math.max(35, Math.min(100, Math.round(cfg.offTopicTokenCap)))
              : config.offTopicTokenCap,
          allowedDomainTags: Array.isArray(cfg.allowedDomainTags)
            ? cfg.allowedDomainTags
                .map((t) => String(t).trim())
                .filter(Boolean)
                .slice(0, 16)
            : config.allowedDomainTags,
          customPersonaNote:
            typeof cfg.customPersonaNote === 'string'
              ? cfg.customPersonaNote.trim().slice(0, 320)
              : config.customPersonaNote,
          updatedAt: new Date().toISOString(),
        };
      }

      let nextShardRevisions = shardRevisions;
      if (raw.shardRevisions && typeof raw.shardRevisions === 'object') {
        const revs = { ...shardRevisions };
        for (let i = 0; i < packStreamer.shardCount; i += 1) {
          const val = (raw.shardRevisions as Record<string, unknown>)[String(i)];
          if (typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 10_000) {
            revs[i] = val;
          }
        }
        nextShardRevisions = revs;
      }

      let nextBranding = branding;
      if (raw.branding && typeof raw.branding === 'object') {
        const br = raw.branding as Record<string, unknown>;
        const safeLogo =
          br.logoDataUrl !== undefined
            ? validateAndSanitizeLogoDataUrl(br.logoDataUrl)
            : branding.logoDataUrl;
        nextBranding = {
          ...branding,
          appName:
            typeof br.appName === 'string' && br.appName.trim()
              ? br.appName.trim().slice(0, 64)
              : branding.appName,
          organizationName:
            typeof br.organizationName === 'string' && br.organizationName.trim()
              ? br.organizationName.trim().slice(0, 120)
              : branding.organizationName,
          welcomeHeadline:
            typeof br.welcomeHeadline === 'string' && br.welcomeHeadline.trim()
              ? br.welcomeHeadline.trim().slice(0, 120)
              : branding.welcomeHeadline,
          welcomeSubtitle:
            typeof br.welcomeSubtitle === 'string' && br.welcomeSubtitle.trim()
              ? br.welcomeSubtitle.trim().slice(0, 260)
              : branding.welcomeSubtitle,
          primaryColor: normalizeHexColor(br.primaryColor, branding.primaryColor),
          defaultTheme:
            br.defaultTheme === 'dark' || br.defaultTheme === 'system' ? br.defaultTheme : 'light',
          logoDataUrl: safeLogo,
          broadcastBanner:
            typeof br.broadcastBanner === 'string'
              ? br.broadcastBanner.trim().slice(0, 220)
              : branding.broadcastBanner,
          footerDisclaimer:
            typeof br.footerDisclaimer === 'string'
              ? br.footerDisclaimer.trim().slice(0, 220)
              : branding.footerDisclaimer,
          starterPrompts: sanitizeStarterPrompts(
            br.starterPrompts,
            branding.starterPrompts,
            nextCategories
          ),
          revision: branding.revision + 1,
          updatedAt: new Date().toISOString(),
        };
      } else {
        nextBranding = {
          ...branding,
          starterPrompts: sanitizeStarterPrompts(
            branding.starterPrompts,
            branding.starterPrompts,
            nextCategories
          ),
        };
      }

      // Atomic commit after every validator succeeded
      categories = nextCategories;
      sections = importedSections;
      config = nextConfig;
      shardRevisions = nextShardRevisions;
      branding = nextBranding;

      recordChange(
        'kb',
        `Imported Admin Backup (${sections.length} Policy Guides + Branding)`,
        'Restored knowledge library, topic categories, assistant rules, and branding from JSON snapshot.',
        [`${sections.length} Policy Guides`, `Branding Rev #${branding.revision}`]
      );
    },
    resetToFactory: () => {
      systemRelease = { ...baseline.release };
      categories = cloneCategories(pack.categories);
      sections = cloneSections(pack.sections);
      config = createDefaultGovernanceConfig(categories, pack.packVersion);
      branding = {
        ...buildInitialBranding(),
        revision: branding.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      shardRevisions = createInitialShardRevisions(packStreamer.shardCount);
      revision += 1;
      config = { ...config, corpusVersion: `${pack.packVersion}-r${revision}` };
      const resetEntry: PwaChangelogEntry = {
        id: `chg-reset-${revision}`,
        revision,
        version: systemRelease.version,
        plane: 'kb',
        timestamp: new Date().toISOString(),
        title: 'Restored Starter Knowledge Pack & Default Branding',
        summary: `Reset to ${pack.packName} (${sections.length} policy guides, ${categories.length} categories) and default branding.`,
        affectedItems: [
          `${sections.length} Policy Guides`,
          `${categories.length} Categories`,
          'Default Branding',
        ],
      };
      changelog = [resetEntry, ...changelog].slice(0, 50);
      notifyClients();
    },
  };
}

const MAX_PDF_INFLATE_BYTES = 8 * 1024 * 1024;

async function nodeInflatePdfStream(bytes: Uint8Array): Promise<Uint8Array | null> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    return new Uint8Array(zlib.inflateSync(buf, { maxOutputLength: MAX_PDF_INFLATE_BYTES }));
  } catch {
    try {
      return new Uint8Array(zlib.inflateRawSync(buf, { maxOutputLength: MAX_PDF_INFLATE_BYTES }));
    } catch {
      return null;
    }
  }
}

async function readAdminBody(
  req: http.IncomingMessage,
  maxBytes = MAX_ADMIN_BODY_BYTES
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      total += c.byteLength;
      if (total > maxBytes) {
        done = true;
        reject(
          Object.assign(
            new Error(`Admin payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`),
            { statusCode: 413 }
          )
        );
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = parseSafeJson(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON object expected'), { statusCode: 400 }));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch (err) {
        if (err && typeof err === 'object' && 'statusCode' in err) {
          reject(err);
          return;
        }
        reject(Object.assign(new Error('Malformed JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function parseTelemetryFiltersFromQuery(searchParams?: URLSearchParams): TelemetryQueryFilters {
  if (!searchParams) return {};
  const filterRaw = searchParams.get('filter') || undefined;
  const categoryRaw = searchParams.get('category') || undefined;
  const languageRaw = searchParams.get('language') || undefined;
  const modeRaw = searchParams.get('executionMode') || undefined;
  const reviewRaw = searchParams.get('reviewStatus') || undefined;
  const searchRaw = searchParams.get('search') || undefined;
  const limitRaw = searchParams.get('limit');
  const offsetRaw = searchParams.get('offset');

  const limit = limitRaw !== null && limitRaw !== '' ? Number(limitRaw) : undefined;
  const offset = offsetRaw !== null && offsetRaw !== '' ? Number(offsetRaw) : undefined;

  return {
    ...(filterRaw === 'all' ||
    filterRaw === 'flagged' ||
    filterRaw === 'helpful' ||
    filterRaw === 'offline' ||
    filterRaw === 'error'
      ? { filter: filterRaw }
      : {}),
    ...(categoryRaw ? { category: categoryRaw } : {}),
    ...(languageRaw ? { language: languageRaw } : {}),
    ...(modeRaw ? { executionMode: modeRaw as TelemetryExecutionMode | 'all' } : {}),
    ...(reviewRaw ? { reviewStatus: reviewRaw as FeedbackReviewStatus | 'all' } : {}),
    ...(searchRaw ? { search: searchRaw } : {}),
    ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}),
  };
}

function requireCapability(
  session: AdminSessionInfo,
  capability: AdminCapability,
  res: http.ServerResponse,
  sendJson: (res: http.ServerResponse, status: number, body: unknown, method?: string) => void,
  method: string,
  message?: string
): boolean {
  if (roleHasCapability(session.role, capability)) return true;
  sendJson(
    res,
    403,
    {
      error: 'Insufficient Permissions',
      message:
        message ||
        `Your role (${session.role}) does not have permission to perform this action.`,
    },
    method
  );
  return false;
}

export async function handleAdminApiRequest(params: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  pathname: string;
  searchParams?: URLSearchParams;
  method: string;
  store: AdminKnowledgeStore;
  session: AdminSessionInfo;
  documentConverter?: DocumentConverterService;
  telemetryStore?: TelemetryStore;
  rbacStore?: RbacStore;
  shardCount: number;
  onTelemetryMutated?: () => void;
  onRbacMutated?: (targetEmail: string) => void;
  persistSnapshot?: (snapshot: PersistedAdminSnapshot, actorEmail?: string | null) => Promise<void>;
  sendJson: (res: http.ServerResponse, status: number, body: unknown, method?: string) => void;
}): Promise<void> {
  const {
    req,
    res,
    pathname,
    searchParams,
    method,
    store,
    session,
    documentConverter,
    telemetryStore,
    rbacStore,
    shardCount,
    onTelemetryMutated,
    onRbacMutated,
    persistSnapshot,
    sendJson,
  } = params;

  const actorEmail = (session.operatorEmail || 'admin@localhost').trim().toLowerCase();

  const flushDbSnapshot = async (): Promise<void> => {
    if (!persistSnapshot) return;
    await persistSnapshot(store.exportSnapshot(), actorEmail);
  };

  const logAudit = async (
    action: string,
    targetType: string,
    targetId: string | null,
    summary: string,
    metadata?: Record<string, unknown>
  ): Promise<void> => {
    if (!rbacStore) return;
    await rbacStore
      .recordAudit({
        actorEmail,
        actorRole: session.role,
        action,
        targetType,
        targetId,
        summary,
        metadata,
      })
      .catch(() => {});
  };

  try {
    if (pathname === '/api/admin/state' && (method === 'GET' || method === 'HEAD')) {
      if (!requireCapability(session, 'read_admin', res, sendJson, method)) return;
      sendJson(res, 200, store.buildConsoleState(session), method);
      return;
    }

    // Dynamic Topic Categories Management
    if (pathname === '/api/admin/categories') {
      if (method === 'GET' || method === 'HEAD') {
        if (!requireCapability(session, 'read_admin', res, sendJson, method)) return;
        sendJson(res, 200, { categories: store.getCategories() }, method);
        return;
      }
      if (method === 'PUT') {
        if (!requireCapability(session, 'edit_kb', res, sendJson, method)) return;
        const body = await readAdminBody(req);
        const updated = store.updateCategories(body.categories);
        await flushDbSnapshot();
        await logAudit(
          'categories.update',
          'taxonomy',
          String(updated.length),
          `Updated ${updated.length} topic categories`
        );
        sendJson(res, 200, {
          categories: updated,
          state: store.buildConsoleState(session),
        });
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' }, method);
      return;
    }

    // RBAC Admin Assignment Routes
    if (pathname === '/api/admin/rbac/users') {
      if (!rbacStore) {
        sendJson(res, 503, { error: 'Admin role store unavailable' }, method);
        return;
      }
      if (method === 'GET' || method === 'HEAD') {
        if (!requireCapability(session, 'read_rbac', res, sendJson, method)) return;
        const users = await rbacStore.listUsers();
        sendJson(
          res,
          200,
          {
            users,
            activeCount: users.filter((u) => u.isActive).length,
            storageBackend: rbacStore.getStorageBackend(),
            authMode: session.authMode,
            currentUserEmail: actorEmail,
            currentUserRole: session.role,
            rbacMatrix: session.rbacMatrix,
          },
          method
        );
        return;
      }
      if (method === 'POST') {
        if (
          !requireCapability(
            session,
            'manage_rbac',
            res,
            sendJson,
            method,
            'Only Super Admins can assign admin roles.'
          )
        ) {
          return;
        }
        const body = await readAdminBody(req);
        const created = await rbacStore.assignUser(
          {
            email: body.email,
            displayName: body.displayName,
            role: body.role,
            department: body.department,
            notes: body.notes,
          },
          { email: actorEmail, role: session.role }
        );
        const users = await rbacStore.listUsers();
        sendJson(res, 201, {
          user: created,
          users,
          activeCount: users.filter((u) => u.isActive).length,
        });
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' }, method);
      return;
    }

    const rbacUserMatch = pathname.match(/^\/api\/admin\/rbac\/users\/([^/]+)$/);
    if (rbacUserMatch) {
      if (!rbacStore) {
        sendJson(res, 503, { error: 'Admin role store unavailable' }, method);
        return;
      }
      if (
        !requireCapability(
          session,
          'manage_rbac',
          res,
          sendJson,
          method,
          'Only Super Admins can update or remove admin accounts.'
        )
      ) {
        return;
      }
      const targetEmail = decodeURIComponent(rbacUserMatch[1]);
      if (method === 'PATCH') {
        const body = await readAdminBody(req);
        const updated = await rbacStore.updateUser(
          targetEmail,
          {
            displayName: body.displayName,
            role: body.role,
            isActive: body.isActive,
            department: body.department,
            notes: body.notes,
          },
          { email: actorEmail, role: session.role }
        );
        if (!updated.isActive) {
          onRbacMutated?.(targetEmail);
        }
        const users = await rbacStore.listUsers();
        sendJson(res, 200, {
          user: updated,
          users,
          activeCount: users.filter((u) => u.isActive).length,
        });
        return;
      }
      if (method === 'DELETE') {
        await rbacStore.removeUser(targetEmail, { email: actorEmail, role: session.role });
        onRbacMutated?.(targetEmail);
        const users = await rbacStore.listUsers();
        sendJson(res, 200, {
          ok: true,
          removedEmail: targetEmail.trim().toLowerCase(),
          users,
          activeCount: users.filter((u) => u.isActive).length,
        });
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' }, method);
      return;
    }

    if (pathname === '/api/admin/audit-logs' && (method === 'GET' || method === 'HEAD')) {
      if (!rbacStore) {
        sendJson(res, 503, { error: 'Audit log store unavailable' }, method);
        return;
      }
      if (!requireCapability(session, 'read_rbac', res, sendJson, method)) return;
      const rawLimit = Number(searchParams?.get('limit') || 50);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
      const logs = await rbacStore.listAuditLogs(limit);
      sendJson(res, 200, { logs, storageBackend: rbacStore.getStorageBackend() }, method);
      return;
    }

    // Telemetry, Questions, Model Responses & Feedback Routes
    if (pathname === '/api/admin/telemetry') {
      if (!telemetryStore) {
        sendJson(res, 503, { error: 'Telemetry store unavailable' }, method);
        return;
      }
      if (method === 'GET' || method === 'HEAD') {
        if (!requireCapability(session, 'read_admin', res, sendJson, method)) return;
        const filters = parseTelemetryFiltersFromQuery(searchParams);
        const summary = await telemetryStore.getAnalytics(filters);
        sendJson(res, 200, summary, method);
        return;
      }
      if (method === 'DELETE') {
        if (
          !requireCapability(
            session,
            'destructive_reset',
            res,
            sendJson,
            method,
            'Only Super Admins can clear the usage and feedback log.'
          )
        ) {
          return;
        }
        await telemetryStore.reset();
        onTelemetryMutated?.();
        await logAudit(
          'telemetry.reset',
          'telemetry',
          'all',
          'Cleared all recorded questions, model responses, and feedback logs'
        );
        const summary = await telemetryStore.getAnalytics();
        sendJson(res, 200, summary, method);
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' }, method);
      return;
    }

    const telemetryReviewMatch = pathname.match(/^\/api\/admin\/telemetry\/([^/]+)\/review$/);
    if (telemetryReviewMatch) {
      if (!telemetryStore) {
        sendJson(res, 503, { error: 'Telemetry store unavailable' }, method);
        return;
      }
      if (method !== 'PATCH') {
        sendJson(res, 405, { error: 'Method Not Allowed' }, method);
        return;
      }
      if (
        !requireCapability(
          session,
          'review_feedback',
          res,
          sendJson,
          method,
          'Only Super Admins and Policy Editors can update feedback review status.'
        )
      ) {
        return;
      }
      const eventId = decodeURIComponent(telemetryReviewMatch[1]);
      const body = await readAdminBody(req);
      const rawStatus = body.reviewStatus;
      if (
        typeof rawStatus !== 'string' ||
        !VALID_REVIEW_STATUSES.has(rawStatus as FeedbackReviewStatus)
      ) {
        sendJson(res, 400, {
          error: 'Invalid reviewStatus. Allowed: open, in_review, resolved, dismissed.',
        });
        return;
      }
      const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote : null;
      const updated = await telemetryStore.updateFeedbackReview(eventId, {
        reviewStatus: rawStatus as FeedbackReviewStatus,
        reviewNote,
        reviewerEmail: actorEmail,
      });
      if (!updated) {
        sendJson(res, 404, { error: 'Feedback entry not found for this question.' });
        return;
      }
      onTelemetryMutated?.();
      await logAudit(
        'feedback.review',
        'feedback',
        eventId,
        `Marked feedback as ${rawStatus}${reviewNote?.trim() ? `: ${reviewNote.trim().slice(0, 120)}` : ''}`,
        { reviewStatus: rawStatus }
      );
      sendJson(res, 200, { event: updated });
      return;
    }

    const telemetryDetailMatch = pathname.match(/^\/api\/admin\/telemetry\/([^/]+)$/);
    if (telemetryDetailMatch) {
      if (!telemetryStore) {
        sendJson(res, 503, { error: 'Telemetry store unavailable' }, method);
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method Not Allowed' }, method);
        return;
      }
      if (!requireCapability(session, 'read_admin', res, sendJson, method)) return;
      const eventId = decodeURIComponent(telemetryDetailMatch[1]);
      const event = await telemetryStore.getEventById(eventId);
      if (!event) {
        sendJson(res, 404, { error: 'Interaction record not found' }, method);
        return;
      }
      sendJson(res, 200, { event }, method);
      return;
    }

    if (pathname === '/api/admin/kb/convert-document' && method === 'POST') {
      if (!requireCapability(session, 'edit_kb', res, sendJson, method)) return;
      if (!documentConverter) {
        sendJson(res, 503, { error: 'Document converter unavailable' });
        return;
      }
      const body = await readAdminBody(req, MAX_CONVERT_BODY_BYTES);
      const b64 = typeof body.base64 === 'string' ? body.base64.trim() : '';
      if (!b64) {
        sendJson(res, 400, { error: 'Missing base64 document payload' });
        return;
      }
      const converted = await documentConverter.convertDocument({
        fileName: typeof body.fileName === 'string' ? body.fileName : 'policy-upload.pdf',
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        base64: b64,
        mode: body.mode === 'local' ? 'local' : 'ai-ocr',
        categories: store.getCategories(),
      });
      sendJson(res, 200, converted);
      return;
    }

    if (pathname === '/api/admin/branding' && method === 'PATCH') {
      if (!requireCapability(session, 'manage_branding', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      const branding = store.updateBranding(body);
      await flushDbSnapshot();
      await logAudit(
        'branding.update',
        'branding',
        String(branding.revision),
        `Updated branding for ${branding.appName} (rev #${branding.revision})`
      );
      sendJson(res, 200, {
        branding,
        state: store.buildConsoleState(session),
      });
      return;
    }

    if (pathname === '/api/admin/branding/reset' && method === 'POST') {
      if (!requireCapability(session, 'manage_branding', res, sendJson, method)) return;
      const branding = store.resetBranding();
      await flushDbSnapshot();
      await logAudit(
        'branding.reset',
        'branding',
        String(branding.revision),
        'Restored default OffgridPWA branding'
      );
      sendJson(res, 200, {
        branding,
        state: store.buildConsoleState(session),
      });
      return;
    }

    if (pathname === '/api/admin/backup' && (method === 'GET' || method === 'HEAD')) {
      if (!requireCapability(session, 'export_backup', res, sendJson, method)) return;
      sendJson(res, 200, store.exportBackup(), method);
      return;
    }

    if (pathname === '/api/admin/backup/import' && method === 'POST') {
      if (!requireCapability(session, 'destructive_reset', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      store.importBackup(body);
      await flushDbSnapshot();
      await logAudit(
        'backup.import',
        'workspace',
        String(store.getRevision()),
        `Imported backup snapshot (${store.getAllSections().length} policy guides)`
      );
      sendJson(res, 200, store.buildConsoleState(session));
      return;
    }

    if (pathname === '/api/admin/kb/extract-pdf' && method === 'POST') {
      if (!requireCapability(session, 'edit_kb', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      const b64 = typeof body.base64 === 'string' ? body.base64.trim() : '';
      if (!b64) {
        sendJson(res, 400, { error: 'Missing base64 PDF payload' });
        return;
      }
      const pdfBytes = new Uint8Array(Buffer.from(b64, 'base64'));
      const extracted = await extractPdfTextFromBytes(pdfBytes, nodeInflatePdfStream);
      sendJson(res, 200, extracted);
      return;
    }

    if (pathname === '/api/admin/kb/sections' && method === 'POST') {
      if (!requireCapability(session, 'edit_kb', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      const created = store.createSection(body);
      await flushDbSnapshot();
      await logAudit(
        'kb.create',
        'policy_section',
        created.id,
        `Added policy guide ${created.documentCode}: ${created.sectionTitle}`
      );
      sendJson(res, 201, {
        created,
        state: store.buildConsoleState(session),
      });
      return;
    }

    if (pathname === '/api/admin/kb/reset' && method === 'POST') {
      if (!requireCapability(session, 'destructive_reset', res, sendJson, method)) return;
      store.resetToFactory();
      await flushDbSnapshot();
      await logAudit(
        'kb.reset',
        'workspace',
        String(store.getRevision()),
        'Restored starter policy library and default branding'
      );
      sendJson(res, 200, store.buildConsoleState(session));
      return;
    }

    if (pathname === '/api/admin/config' && method === 'PATCH') {
      if (!requireCapability(session, 'manage_config', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      const cfg = store.updateConfig(body);
      await flushDbSnapshot();
      await logAudit(
        'config.update',
        'config',
        String(store.getRevision()),
        `Updated assistant rules (mode=${cfg.defaultRoutingMode}, off-topic limit=${cfg.offTopicTokenCap})`
      );
      sendJson(res, 200, store.buildConsoleState(session));
      return;
    }

    if (pathname === '/api/admin/system-release' && method === 'POST') {
      if (!requireCapability(session, 'manage_releases', res, sendJson, method)) return;
      const body = await readAdminBody(req);
      const release = store.publishSystemRelease(body);
      await flushDbSnapshot();
      await logAudit(
        'release.publish',
        'release',
        release.version,
        `Published update notice v${release.version}: ${release.title}`
      );
      sendJson(res, 201, {
        release,
        manifest: store.buildUpdateManifest(),
        state: store.buildConsoleState(session),
      });
      return;
    }

    const shardBumpMatch = pathname.match(/^\/api\/admin\/vault\/shards\/(\d+)\/bump$/);
    if (shardBumpMatch && method === 'POST') {
      if (!requireCapability(session, 'manage_releases', res, sendJson, method)) return;
      const shardId = Number(shardBumpMatch[1]);
      const nextRev = store.bumpShardRevision(shardId);
      if (nextRev === null) {
        sendJson(res, 404, { error: `Shard index out of range (0..${shardCount - 1})` });
        return;
      }
      await flushDbSnapshot();
      await logAudit(
        'vault.bump',
        'topic_pack',
        String(shardId),
        `Published offline Topic Pack #${shardId + 1} revision #${nextRev}`
      );
      sendJson(res, 200, {
        shardId,
        newRevision: nextRev,
        state: store.buildConsoleState(session),
      });
      return;
    }

    const secMatch = pathname.match(/^\/api\/admin\/kb\/sections\/([^/]+)$/);
    if (secMatch) {
      if (!requireCapability(session, 'edit_kb', res, sendJson, method)) return;
      const sectionId = decodeURIComponent(secMatch[1]);
      if (method === 'PATCH') {
        const body = await readAdminBody(req);
        const updated = store.updateSection(sectionId, body);
        if (!updated) {
          sendJson(res, 404, { error: 'Policy section not found' });
          return;
        }
        await flushDbSnapshot();
        await logAudit(
          'kb.update',
          'policy_section',
          sectionId,
          `Updated policy guide ${updated.documentCode}: ${updated.sectionTitle}`
        );
        sendJson(res, 200, {
          updated,
          state: store.buildConsoleState(session),
        });
        return;
      }
      if (method === 'DELETE') {
        const ok = store.deleteSection(sectionId);
        if (!ok) {
          sendJson(res, 404, { error: 'Policy section not found' });
          return;
        }
        await flushDbSnapshot();
        await logAudit(
          'kb.delete',
          'policy_section',
          sectionId,
          `Removed policy guide ${sectionId}`
        );
        sendJson(res, 200, store.buildConsoleState(session));
        return;
      }
    }

    sendJson(res, 404, { error: 'Admin API route not found' }, method);
  } catch (err) {
    const rawStatus =
      err && typeof err === 'object' && 'statusCode' in err
        ? Number((err as { statusCode: number }).statusCode)
        : 500;
    if (rawStatus >= 400 && rawStatus < 500) {
      sendJson(res, rawStatus, {
        error: err instanceof Error ? err.message : 'Invalid admin request',
      });
    } else {
      defaultLogger.error('admin_api_internal_error', { pathname, method, error: err });
      sendJson(res, 500, {
        error: 'Internal server error',
      });
    }
  }
}
