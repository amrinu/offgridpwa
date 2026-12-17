import fs from 'node:fs';
import type { Sql } from 'postgres';
import { parseSafeJson, writeFileAtomicPrivate } from './safeJson';
import type {
  AiEngineTier,
  AuthProviderKind,
  ComputeBackend,
  DetectedLanguageLabel,
  FeedbackReviewStatus,
  GroundingMode,
  IntentTier,
  ResponseLengthMode,
  RoutingMode,
  StorageBackendKind,
  TelemetryAnalyticsSummary,
  TelemetryCitationSummary,
  TelemetryEvent,
  TelemetryExecutionMode,
  TelemetryFeedbackRating,
  TelemetryQueryFilters,
  TelemetryResponseStatus,
  TopicCategoryId,
} from '../src/types';

const MAX_MEMORY_STORED_EVENTS = 2000;
const MAX_BATCH_EVENTS = 200;
const DEFAULT_PAGE_LIMIT = 100;
const MAX_PAGE_LIMIT = 500;
const MAX_EXPORT_LIMIT = 5000;

const VALID_INTENTS = new Set<IntentTier>(['in-scope', 'smalltalk', 'out-of-scope']);
const VALID_EXEC_MODES = new Set<TelemetryExecutionMode>([
  'cloud-hybrid',
  'local-offline',
  'auto-failover',
]);
const VALID_RESPONSE_STATUSES = new Set<TelemetryResponseStatus>(['ok', 'error', 'refused']);
const VALID_ENGINE_TIERS = new Set<AiEngineTier>([
  'not-downloaded',
  'gemma-3-local',
  'cloud-ai',
]);
const VALID_BACKENDS = new Set<Exclude<ComputeBackend, null>>([
  'webgpu',
  'wasm',
  'cloud-api',
]);
const VALID_ROUTING = new Set<RoutingMode>(['hybrid-auto', 'local-only']);
const VALID_GROUNDING = new Set<GroundingMode>(['factual-rag', 'strict-sop', 'conversational']);
const VALID_LENGTHS = new Set<ResponseLengthMode>(['concise', 'standard', 'detailed']);
const VALID_AUTH_PROVIDERS = new Set<AuthProviderKind>([
  'oidc',
  'google-oauth',
  'cloud-iap',
  'local-dev',
]);
export const VALID_REVIEW_STATUSES = new Set<FeedbackReviewStatus>([
  'open',
  'in_review',
  'resolved',
  'dismissed',
]);

export interface TelemetryActor {
  email?: string | null;
  name?: string | null;
  authProvider?: AuthProviderKind | null;
}

export interface TelemetryUpsertResult {
  accepted: number;
  totalStored: number;
  syncedEventIds: string[];
}

export interface FeedbackReviewUpdate {
  reviewStatus: FeedbackReviewStatus;
  reviewNote?: string | null;
  reviewerEmail: string;
}

export interface TelemetryStore {
  getStorageBackend: () => StorageBackendKind;
  upsertBatch: (
    rawEvents: unknown[],
    actor?: TelemetryActor
  ) => TelemetryUpsertResult | Promise<TelemetryUpsertResult>;
  getAnalytics: (
    filters?: TelemetryQueryFilters
  ) => TelemetryAnalyticsSummary | Promise<TelemetryAnalyticsSummary>;
  getEventById: (eventId: string) => TelemetryEvent | null | Promise<TelemetryEvent | null>;
  updateFeedbackReview: (
    eventId: string,
    update: FeedbackReviewUpdate
  ) => TelemetryEvent | null | Promise<TelemetryEvent | null>;
  reset: () => void | Promise<void>;
}

export interface SyncTelemetryStore extends TelemetryStore {
  upsertBatch: (rawEvents: unknown[], actor?: TelemetryActor) => TelemetryUpsertResult;
  getAnalytics: (filters?: TelemetryQueryFilters) => TelemetryAnalyticsSummary;
  getEventById: (eventId: string) => TelemetryEvent | null;
  updateFeedbackReview: (
    eventId: string,
    update: FeedbackReviewUpdate
  ) => TelemetryEvent | null;
  reset: () => void;
}

interface PersistedTelemetrySnapshot {
  schemaVersion: 1;
  updatedAt: string;
  events: TelemetryEvent[];
}

function sanitizeCategorySlug(raw: unknown, fallback: TopicCategoryId = 'all'): TopicCategoryId {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function sanitizeLanguageLabel(raw: unknown): DetectedLanguageLabel {
  if (typeof raw !== 'string') return 'English';
  const cleaned = raw.replace(/[\r\n\0]/g, ' ').trim().slice(0, 48);
  return cleaned || 'English';
}

function normalizeQuestionText(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 600);
}

function domainFromEmail(email?: string): string | undefined {
  if (!email) return undefined;
  const idx = email.indexOf('@');
  if (idx <= 0 || idx === email.length - 1) return undefined;
  return email.slice(idx + 1).toLowerCase().slice(0, 128);
}

function toIso(val: unknown, fallback: string): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' && val && !Number.isNaN(Date.parse(val))) {
    return new Date(val).toISOString();
  }
  return fallback;
}

function toOptionalIso(val: unknown): string | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' && val && !Number.isNaN(Date.parse(val))) {
    return new Date(val).toISOString();
  }
  return undefined;
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function sanitizeCitations(raw: unknown): TelemetryCitationSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: TelemetryCitationSummary[] = [];
  for (const item of raw.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const documentCode =
      typeof rec.documentCode === 'string' ? rec.documentCode.trim().slice(0, 140) : '';
    const sectionId =
      typeof rec.sectionId === 'string' ? rec.sectionId.trim().slice(0, 160) : '';
    const sectionCode =
      typeof rec.sectionCode === 'string' ? rec.sectionCode.trim().slice(0, 80) : '';
    const sectionTitle =
      typeof rec.sectionTitle === 'string' ? rec.sectionTitle.trim().slice(0, 200) : '';
    if (!documentCode && !sectionId) continue;
    const category =
      typeof rec.category === 'string' && rec.category.trim()
        ? sanitizeCategorySlug(rec.category)
        : undefined;
    const score =
      typeof rec.score === 'number' && Number.isFinite(rec.score)
        ? Number(rec.score.toFixed(4))
        : undefined;
    out.push({
      sectionId: sectionId || documentCode,
      documentCode: documentCode || sectionId,
      sectionCode,
      sectionTitle,
      ...(category && category !== 'all' ? { category } : {}),
      ...(score !== undefined ? { score } : {}),
    });
  }
  return out;
}

export function sanitizeTelemetryEvent(
  raw: unknown,
  syncedAt: string,
  actor?: TelemetryActor
): TelemetryEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const eventId =
    typeof obj.eventId === 'string' && obj.eventId.trim()
      ? obj.eventId.replace(/[\r\n\0]/g, '').trim().slice(0, 96)
      : '';
  const query =
    typeof obj.query === 'string' && obj.query.trim()
      ? obj.query.replace(/\0/g, '').trim().slice(0, 4000)
      : '';
  if (!eventId || !query) return null;

  const threadId =
    typeof obj.threadId === 'string' && obj.threadId.trim()
      ? obj.threadId.replace(/[\r\n\0]/g, '').trim().slice(0, 96)
      : undefined;
  const turnIndex =
    typeof obj.turnIndex === 'number' && Number.isFinite(obj.turnIndex) && obj.turnIndex >= 1
      ? Math.min(10_000, Math.round(obj.turnIndex))
      : undefined;

  const timestamp =
    typeof obj.timestamp === 'string' && !Number.isNaN(Date.parse(obj.timestamp))
      ? new Date(obj.timestamp).toISOString()
      : syncedAt;

  const responseText =
    typeof obj.responseText === 'string' && obj.responseText.trim()
      ? obj.responseText.replace(/\0/g, '').trim().slice(0, 32_000)
      : undefined;

  const errorMessage =
    typeof obj.errorMessage === 'string' && obj.errorMessage.trim()
      ? obj.errorMessage.replace(/\0/g, '').trim().slice(0, 1000)
      : undefined;

  const intentTier: IntentTier =
    typeof obj.intentTier === 'string' && VALID_INTENTS.has(obj.intentTier as IntentTier)
      ? (obj.intentTier as IntentTier)
      : 'in-scope';

  const responseStatus: TelemetryResponseStatus =
    typeof obj.responseStatus === 'string' &&
    VALID_RESPONSE_STATUSES.has(obj.responseStatus as TelemetryResponseStatus)
      ? (obj.responseStatus as TelemetryResponseStatus)
      : errorMessage
        ? 'error'
        : intentTier === 'out-of-scope'
          ? 'refused'
          : 'ok';

  const category = sanitizeCategorySlug(obj.category, 'all');
  const categoryFilter =
    typeof obj.categoryFilter === 'string' && obj.categoryFilter.trim()
      ? sanitizeCategorySlug(obj.categoryFilter, 'all')
      : undefined;

  const executionMode: TelemetryExecutionMode =
    typeof obj.executionMode === 'string' &&
    VALID_EXEC_MODES.has(obj.executionMode as TelemetryExecutionMode)
      ? (obj.executionMode as TelemetryExecutionMode)
      : 'cloud-hybrid';
  const engineTier: AiEngineTier | undefined =
    typeof obj.engineTier === 'string' && VALID_ENGINE_TIERS.has(obj.engineTier as AiEngineTier)
      ? (obj.engineTier as AiEngineTier)
      : undefined;
  const computeBackend: ComputeBackend | undefined =
    typeof obj.computeBackend === 'string' &&
    VALID_BACKENDS.has(obj.computeBackend as Exclude<ComputeBackend, null>)
      ? (obj.computeBackend as Exclude<ComputeBackend, null>)
      : undefined;
  const routingMode: RoutingMode | undefined =
    typeof obj.routingMode === 'string' && VALID_ROUTING.has(obj.routingMode as RoutingMode)
      ? (obj.routingMode as RoutingMode)
      : undefined;
  const groundingMode: GroundingMode | undefined =
    typeof obj.groundingMode === 'string' &&
    VALID_GROUNDING.has(obj.groundingMode as GroundingMode)
      ? (obj.groundingMode as GroundingMode)
      : undefined;
  const responseLengthMode: ResponseLengthMode | undefined =
    typeof obj.responseLengthMode === 'string' &&
    VALID_LENGTHS.has(obj.responseLengthMode as ResponseLengthMode)
      ? (obj.responseLengthMode as ResponseLengthMode)
      : undefined;

  const detectedLanguage = sanitizeLanguageLabel(obj.detectedLanguage);

  const modelLabel =
    typeof obj.modelLabel === 'string' && obj.modelLabel.trim()
      ? obj.modelLabel.replace(/[\r\n\0]/g, ' ').trim().slice(0, 120)
      : executionMode === 'cloud-hybrid'
        ? 'Cloud AI'
        : 'Google Gemma 3 1B-IT';

  const latencyMs =
    typeof obj.latencyMs === 'number' && Number.isFinite(obj.latencyMs) && obj.latencyMs >= 0
      ? Math.min(600_000, Math.round(obj.latencyMs))
      : 0;
  const tokensGenerated =
    typeof obj.tokensGenerated === 'number' &&
    Number.isFinite(obj.tokensGenerated) &&
    obj.tokensGenerated >= 0
      ? Math.min(100_000, Math.round(obj.tokensGenerated))
      : undefined;
  const tokensPerSec =
    typeof obj.tokensPerSec === 'number' &&
    Number.isFinite(obj.tokensPerSec) &&
    obj.tokensPerSec >= 0
      ? Math.min(100_000, Number(obj.tokensPerSec.toFixed(2)))
      : undefined;
  const networkBytesUsed =
    typeof obj.networkBytesUsed === 'number' &&
    Number.isFinite(obj.networkBytesUsed) &&
    obj.networkBytesUsed >= 0
      ? Math.min(100_000_000, Math.round(obj.networkBytesUsed))
      : undefined;
  const topScore =
    typeof obj.topScore === 'number' && Number.isFinite(obj.topScore) && obj.topScore >= 0
      ? Math.min(10_000, Number(obj.topScore.toFixed(4)))
      : undefined;

  const citations = sanitizeCitations(obj.citations);
  const citedDocuments = Array.isArray(obj.citedDocuments)
    ? Array.from(
        new Set(
          obj.citedDocuments
            .map((c) => (typeof c === 'string' ? c.trim().slice(0, 140) : ''))
            .filter(Boolean)
        )
      ).slice(0, 10)
    : citations.map((c) => c.documentCode).slice(0, 10);

  const followUpPrompts = Array.isArray(obj.followUpPrompts)
    ? obj.followUpPrompts
        .map((p) => (typeof p === 'string' ? p.replace(/\0/g, '').trim().slice(0, 240) : ''))
        .filter(Boolean)
        .slice(0, 5)
    : undefined;

  const feedback: TelemetryFeedbackRating | undefined =
    obj.feedback === 'up' || obj.feedback === 'down' ? obj.feedback : undefined;
  const feedbackReason =
    feedback === 'down' && typeof obj.feedbackReason === 'string' && obj.feedbackReason.trim()
      ? obj.feedbackReason.replace(/[\r\n\0]/g, ' ').trim().slice(0, 100)
      : undefined;
  const feedbackNote =
    feedback === 'down' && typeof obj.feedbackNote === 'string' && obj.feedbackNote.trim()
      ? obj.feedbackNote.replace(/\0/g, '').trim().slice(0, 1000)
      : undefined;
  const feedbackSubmittedAt = feedback
    ? toOptionalIso(obj.feedbackSubmittedAt) ?? syncedAt
    : undefined;

  const offlinePacksMounted =
    typeof obj.offlinePacksMounted === 'number' &&
    Number.isFinite(obj.offlinePacksMounted) &&
    obj.offlinePacksMounted >= 0
      ? Math.min(50, Math.round(obj.offlinePacksMounted))
      : undefined;
  const kbRevision =
    typeof obj.kbRevision === 'number' && Number.isFinite(obj.kbRevision) && obj.kbRevision >= 1
      ? Math.min(1_000_000, Math.round(obj.kbRevision))
      : undefined;
  const appVersion =
    typeof obj.appVersion === 'string' && obj.appVersion.trim()
      ? obj.appVersion.replace(/[\r\n\0]/g, '').trim().slice(0, 32)
      : undefined;
  const devicePlatform =
    typeof obj.devicePlatform === 'string' && obj.devicePlatform.trim()
      ? obj.devicePlatform.replace(/[\r\n\0]/g, '').trim().slice(0, 48)
      : undefined;
  const isInstalledPwa =
    typeof obj.isInstalledPwa === 'boolean' ? obj.isInstalledPwa : undefined;

  // Authoritatively attribute user identity from server-verified session
  const userEmail =
    typeof actor?.email === 'string' && actor.email.trim()
      ? actor.email.trim().toLowerCase().slice(0, 254)
      : undefined;
  const userName =
    typeof actor?.name === 'string' && actor.name.trim()
      ? actor.name.replace(/[\r\n\0|]/g, '').trim().slice(0, 120)
      : undefined;
  const userDomain = domainFromEmail(userEmail);
  const authProvider: AuthProviderKind | undefined =
    actor?.authProvider && VALID_AUTH_PROVIDERS.has(actor.authProvider)
      ? actor.authProvider
      : undefined;

  return {
    eventId,
    ...(threadId ? { threadId } : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
    timestamp,
    query,
    ...(responseText !== undefined ? { responseText } : {}),
    responseStatus,
    ...(errorMessage ? { errorMessage } : {}),
    category,
    ...(categoryFilter ? { categoryFilter } : {}),
    intentTier,
    executionMode,
    ...(engineTier ? { engineTier } : {}),
    modelLabel,
    ...(computeBackend ? { computeBackend } : {}),
    ...(routingMode ? { routingMode } : {}),
    ...(groundingMode ? { groundingMode } : {}),
    ...(responseLengthMode ? { responseLengthMode } : {}),
    detectedLanguage,
    latencyMs,
    ...(tokensGenerated !== undefined ? { tokensGenerated } : {}),
    ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
    ...(networkBytesUsed !== undefined ? { networkBytesUsed } : {}),
    ...(topScore !== undefined ? { topScore } : {}),
    citedDocuments,
    ...(citations.length > 0 ? { citations } : {}),
    ...(followUpPrompts && followUpPrompts.length > 0 ? { followUpPrompts } : {}),
    ...(feedback ? { feedback, reviewStatus: 'open' as const } : {}),
    ...(feedbackReason ? { feedbackReason } : {}),
    ...(feedbackNote ? { feedbackNote } : {}),
    ...(feedbackSubmittedAt ? { feedbackSubmittedAt } : {}),
    ...(userEmail ? { userEmail } : {}),
    ...(userName ? { userName } : {}),
    ...(userDomain ? { userDomain } : {}),
    ...(authProvider ? { authProvider } : {}),
    originOffline: Boolean(obj.originOffline),
    ...(obj.failoverFromCloud !== undefined
      ? { failoverFromCloud: Boolean(obj.failoverFromCloud) }
      : {}),
    ...(offlinePacksMounted !== undefined ? { offlinePacksMounted } : {}),
    ...(kbRevision !== undefined ? { kbRevision } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(devicePlatform ? { devicePlatform } : {}),
    ...(isInstalledPwa !== undefined ? { isInstalledPwa } : {}),
    syncedAt,
  };
}

function normalizeFilters(raw?: TelemetryQueryFilters): Required<TelemetryQueryFilters> {
  const filter =
    raw?.filter === 'flagged' ||
    raw?.filter === 'helpful' ||
    raw?.filter === 'offline' ||
    raw?.filter === 'error'
      ? raw.filter
      : 'all';
  const category = sanitizeCategorySlug(raw?.category, 'all');
  const language =
    typeof raw?.language === 'string' && raw.language.trim() && raw.language !== 'all'
      ? raw.language.trim().slice(0, 60)
      : 'all';
  const executionMode =
    raw?.executionMode &&
    raw.executionMode !== 'all' &&
    VALID_EXEC_MODES.has(raw.executionMode)
      ? raw.executionMode
      : 'all';
  const reviewStatus =
    raw?.reviewStatus &&
    raw.reviewStatus !== 'all' &&
    VALID_REVIEW_STATUSES.has(raw.reviewStatus)
      ? raw.reviewStatus
      : 'all';
  const search = typeof raw?.search === 'string' ? raw.search.trim().slice(0, 200) : '';
  const rawLimit =
    typeof raw?.limit === 'number' && Number.isFinite(raw.limit)
      ? Math.round(raw.limit)
      : DEFAULT_PAGE_LIMIT;
  const maxCap = rawLimit > MAX_PAGE_LIMIT ? MAX_EXPORT_LIMIT : MAX_PAGE_LIMIT;
  const limit = Math.max(1, Math.min(maxCap, rawLimit));
  const offset =
    typeof raw?.offset === 'number' && Number.isFinite(raw.offset) && raw.offset > 0
      ? Math.min(1_000_000, Math.round(raw.offset))
      : 0;
  return { filter, category, language, executionMode, reviewStatus, search, limit, offset };
}

export function createTelemetryStore(
  options: { stateFilePath?: string | null } = {}
): SyncTelemetryStore {
  const stateFilePath = options.stateFilePath ?? null;
  const eventsById = new Map<string, TelemetryEvent>();
  let updatedAt = new Date().toISOString();

  if (stateFilePath) {
    try {
      if (fs.existsSync(stateFilePath)) {
        const parsed = parseSafeJson(
          fs.readFileSync(stateFilePath, 'utf8')
        ) as Partial<PersistedTelemetrySnapshot>;
        if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.events)) {
          for (const ev of parsed.events.slice(0, MAX_MEMORY_STORED_EVENTS)) {
            if (ev && typeof ev.eventId === 'string' && ev.eventId) {
              eventsById.set(ev.eventId, ev);
            }
          }
          if (typeof parsed.updatedAt === 'string') {
            updatedAt = parsed.updatedAt;
          }
        }
      }
    } catch {
      // Ignore corrupt file and start cleanly
    }
  }

  function sortedEvents(): TelemetryEvent[] {
    return Array.from(eventsById.values()).sort((a, b) =>
      b.timestamp.localeCompare(a.timestamp)
    );
  }

  function persistToDisk(): void {
    if (!stateFilePath) return;
    try {
      const snapshot: PersistedTelemetrySnapshot = {
        schemaVersion: 1,
        updatedAt,
        events: sortedEvents().slice(0, MAX_MEMORY_STORED_EVENTS),
      };
      writeFileAtomicPrivate(stateFilePath, JSON.stringify(snapshot, null, 2));
    } catch {
      // Non-fatal in read-only environments
    }
  }

  return {
    getStorageBackend: () => (stateFilePath ? 'local-file' : 'memory'),

    upsertBatch: (rawEvents: unknown[], actor?: TelemetryActor): TelemetryUpsertResult => {
      const nowIso = new Date().toISOString();
      const syncedEventIds: string[] = [];
      for (const item of rawEvents.slice(0, MAX_BATCH_EVENTS)) {
        const clean = sanitizeTelemetryEvent(item, nowIso, actor);
        if (!clean) continue;

        const existing = eventsById.get(clean.eventId);
        if (existing) {
          if (
            existing.userEmail &&
            clean.userEmail &&
            existing.userEmail !== clean.userEmail
          ) {
            continue;
          }
          const nextFeedback = clean.feedback ?? existing.feedback;
          const feedbackChanged =
            clean.feedback !== undefined && clean.feedback !== existing.feedback;
          const nextReviewStatus = nextFeedback
            ? feedbackChanged && clean.feedback === 'down'
              ? 'open'
              : (existing.reviewStatus ?? 'open')
            : undefined;
          eventsById.set(clean.eventId, {
            ...existing,
            ...clean,
            query: existing.query,
            modelLabel: existing.modelLabel,
            responseStatus:
              existing.responseStatus === 'error' ? 'error' : clean.responseStatus,
            originOffline: existing.originOffline || clean.originOffline,
            failoverFromCloud: Boolean(existing.failoverFromCloud || clean.failoverFromCloud),
            timestamp: existing.timestamp,
            responseText: clean.responseText ?? existing.responseText,
            citations:
              clean.citations && clean.citations.length > 0
                ? clean.citations
                : existing.citations,
            citedDocuments:
              clean.citedDocuments.length > 0 ? clean.citedDocuments : existing.citedDocuments,
            followUpPrompts:
              clean.followUpPrompts && clean.followUpPrompts.length > 0
                ? clean.followUpPrompts
                : existing.followUpPrompts,
            latencyMs: clean.latencyMs > 0 ? clean.latencyMs : existing.latencyMs,
            tokensGenerated: clean.tokensGenerated ?? existing.tokensGenerated,
            tokensPerSec: clean.tokensPerSec ?? existing.tokensPerSec,
            userEmail: existing.userEmail || clean.userEmail,
            userName: existing.userName || clean.userName,
            userDomain: existing.userDomain || clean.userDomain,
            feedback: nextFeedback,
            feedbackReason:
              clean.feedback === 'up'
                ? undefined
                : (clean.feedbackReason ?? existing.feedbackReason),
            feedbackNote:
              clean.feedbackNote !== undefined
                ? clean.feedbackNote
                : clean.feedback === 'up'
                  ? undefined
                  : existing.feedbackNote,
            feedbackSubmittedAt: clean.feedback
              ? (clean.feedbackSubmittedAt ?? nowIso)
              : existing.feedbackSubmittedAt,
            reviewStatus: nextReviewStatus,
            reviewNote: existing.reviewNote,
            reviewedByEmail: existing.reviewedByEmail,
            reviewedAt: existing.reviewedAt,
            syncedAt: nowIso,
          });
        } else {
          eventsById.set(clean.eventId, clean);
        }
        syncedEventIds.push(clean.eventId);
      }

      if (eventsById.size > MAX_MEMORY_STORED_EVENTS) {
        const keep = sortedEvents().slice(0, MAX_MEMORY_STORED_EVENTS);
        eventsById.clear();
        for (const ev of keep) {
          eventsById.set(ev.eventId, ev);
        }
      }

      if (syncedEventIds.length > 0) {
        updatedAt = nowIso;
        persistToDisk();
      }

      return {
        accepted: syncedEventIds.length,
        totalStored: eventsById.size,
        syncedEventIds,
      };
    },

    getAnalytics: (rawFilters?: TelemetryQueryFilters): TelemetryAnalyticsSummary => {
      const f = normalizeFilters(rawFilters);
      const all = sortedEvents();
      let onlineQueries = 0;
      let offlineSyncedQueries = 0;
      let errorCount = 0;
      let helpfulCount = 0;
      let flaggedCount = 0;
      let openFlaggedCount = 0;
      let latencySum = 0;
      let latencyCount = 0;
      const usersSet = new Set<string>();

      const queryMap = new Map<string, { display: string; count: number; flaggedCount: number }>();
      const categoryCounts = new Map<string, number>();
      const langCounts = new Map<string, number>();
      const modeStats = new Map<
        TelemetryExecutionMode,
        { count: number; latSum: number; latN: number }
      >();
      const modelStats = new Map<string, { count: number; latSum: number; latN: number }>();

      for (const ev of all) {
        if (ev.originOffline) offlineSyncedQueries += 1;
        else onlineQueries += 1;

        if (ev.responseStatus === 'error') errorCount += 1;
        if (ev.userEmail) usersSet.add(ev.userEmail);

        if (ev.latencyMs > 0) {
          latencySum += ev.latencyMs;
          latencyCount += 1;
        }

        if (ev.feedback === 'up') helpfulCount += 1;
        else if (ev.feedback === 'down') {
          flaggedCount += 1;
          if (!ev.reviewStatus || ev.reviewStatus === 'open' || ev.reviewStatus === 'in_review') {
            openFlaggedCount += 1;
          }
        }

        const normQ = normalizeQuestionText(ev.query);
        const qRec = queryMap.get(normQ) ?? {
          display: ev.query.trim(),
          count: 0,
          flaggedCount: 0,
        };
        qRec.count += 1;
        if (ev.feedback === 'down') qRec.flaggedCount += 1;
        queryMap.set(normQ, qRec);

        const catKey = ev.category || 'all';
        categoryCounts.set(catKey, (categoryCounts.get(catKey) ?? 0) + 1);

        const langKey = ev.detectedLanguage || 'English';
        langCounts.set(langKey, (langCounts.get(langKey) ?? 0) + 1);

        const ms = modeStats.get(ev.executionMode) ?? { count: 0, latSum: 0, latN: 0 };
        ms.count += 1;
        if (ev.latencyMs > 0) {
          ms.latSum += ev.latencyMs;
          ms.latN += 1;
        }
        modeStats.set(ev.executionMode, ms);

        const mdl = ev.modelLabel || 'Unknown';
        const mdls = modelStats.get(mdl) ?? { count: 0, latSum: 0, latN: 0 };
        mdls.count += 1;
        if (ev.latencyMs > 0) {
          mdls.latSum += ev.latencyMs;
          mdls.latN += 1;
        }
        modelStats.set(mdl, mdls);
      }

      const needle = f.search.toLowerCase();
      const filtered = all.filter((ev) => {
        if (f.filter === 'flagged' && ev.feedback !== 'down') return false;
        if (f.filter === 'helpful' && ev.feedback !== 'up') return false;
        if (f.filter === 'offline' && !ev.originOffline) return false;
        if (f.filter === 'error' && ev.responseStatus !== 'error') return false;
        if (f.category !== 'all' && ev.category !== f.category) return false;
        if (f.language !== 'all' && ev.detectedLanguage !== f.language) return false;
        if (f.executionMode !== 'all' && ev.executionMode !== f.executionMode) return false;
        if (f.reviewStatus !== 'all') {
          if (!ev.feedback) return false;
          if ((ev.reviewStatus ?? 'open') !== f.reviewStatus) return false;
        }
        if (needle) {
          const hay = [
            ev.query,
            ev.responseText || '',
            ev.userEmail || '',
            ev.userName || '',
            ev.feedbackReason || '',
            ev.feedbackNote || '',
            ev.modelLabel,
            ev.citedDocuments.join(' '),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      });

      const page = filtered.slice(f.offset, f.offset + f.limit);
      const totalRated = helpfulCount + flaggedCount;
      const helpfulRatePct =
        totalRated > 0 ? Number(((helpfulCount / totalRated) * 100).toFixed(1)) : null;

      return {
        totalQueries: all.length,
        filteredCount: filtered.length,
        uniqueUsers: usersSet.size,
        onlineQueries,
        offlineSyncedQueries,
        errorCount,
        avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0,
        helpfulCount,
        flaggedCount,
        openFlaggedCount,
        helpfulRatePct,
        topQueries: Array.from(queryMap.values())
          .sort((a, b) => b.count - a.count || b.flaggedCount - a.flaggedCount)
          .slice(0, 10)
          .map((q) => ({ query: q.display, count: q.count, flaggedCount: q.flaggedCount })),
        byCategory: Array.from(categoryCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([category, count]) => ({ category, count })),
        byLanguage: Array.from(langCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([language, count]) => ({ language, count })),
        byExecutionMode: Array.from(modeStats.entries())
          .sort((a, b) => b[1].count - a[1].count)
          .map(([mode, s]) => ({
            mode,
            count: s.count,
            avgLatencyMs: s.latN > 0 ? Math.round(s.latSum / s.latN) : 0,
          })),
        byModel: Array.from(modelStats.entries())
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 8)
          .map(([model, s]) => ({
            model,
            count: s.count,
            avgLatencyMs: s.latN > 0 ? Math.round(s.latSum / s.latN) : 0,
          })),
        events: page,
        limit: f.limit,
        offset: f.offset,
        hasMore: f.offset + page.length < filtered.length,
        storageBackend: stateFilePath ? 'local-file' : 'memory',
        updatedAt,
      };
    },

    getEventById: (eventId: string): TelemetryEvent | null => {
      const ev = eventsById.get(eventId);
      return ev ? { ...ev } : null;
    },

    updateFeedbackReview: (
      eventId: string,
      update: FeedbackReviewUpdate
    ): TelemetryEvent | null => {
      const ev = eventsById.get(eventId);
      if (!ev || !ev.feedback) return null;
      const nowIso = new Date().toISOString();
      const cleanNote =
        typeof update.reviewNote === 'string' && update.reviewNote.trim()
          ? update.reviewNote.trim().slice(0, 1000)
          : undefined;
      const next: TelemetryEvent = {
        ...ev,
        reviewStatus: update.reviewStatus,
        reviewNote: cleanNote,
        reviewedByEmail: update.reviewerEmail.trim().toLowerCase().slice(0, 254),
        reviewedAt: nowIso,
      };
      eventsById.set(eventId, next);
      updatedAt = nowIso;
      persistToDisk();
      return { ...next };
    },

    reset: (): void => {
      eventsById.clear();
      updatedAt = new Date().toISOString();
      persistToDisk();
    },
  };
}

function mapInteractionRow(row: Record<string, unknown>): TelemetryEvent {
  const nowFallback = new Date().toISOString();
  const citedDocuments = Array.isArray(row.cited_documents)
    ? (row.cited_documents as unknown[]).map((c) => String(c))
    : [];
  const followUpPrompts = Array.isArray(row.follow_up_prompts)
    ? (row.follow_up_prompts as unknown[]).map((c) => String(c)).filter(Boolean)
    : [];
  let citations: TelemetryCitationSummary[] = [];
  if (Array.isArray(row.citations_json)) {
    citations = sanitizeCitations(row.citations_json);
  } else if (typeof row.citations_json === 'string') {
    try {
      citations = sanitizeCitations(JSON.parse(row.citations_json));
    } catch {
      citations = [];
    }
  }

  const rating: TelemetryFeedbackRating | undefined =
    row.fb_rating === 'up' || row.fb_rating === 'down' ? row.fb_rating : undefined;
  const reviewStatus: FeedbackReviewStatus | undefined =
    rating &&
    typeof row.fb_review_status === 'string' &&
    VALID_REVIEW_STATUSES.has(row.fb_review_status as FeedbackReviewStatus)
      ? (row.fb_review_status as FeedbackReviewStatus)
      : rating
        ? 'open'
        : undefined;

  return {
    eventId: String(row.event_id || ''),
    ...(row.thread_id ? { threadId: String(row.thread_id) } : {}),
    ...(row.turn_index !== null && row.turn_index !== undefined
      ? { turnIndex: Number(row.turn_index) }
      : {}),
    timestamp: toIso(row.asked_at, nowFallback),
    query: String(row.question_text || ''),
    ...(typeof row.response_text === 'string' ? { responseText: row.response_text } : {}),
    responseStatus:
      typeof row.response_status === 'string' &&
      VALID_RESPONSE_STATUSES.has(row.response_status as TelemetryResponseStatus)
        ? (row.response_status as TelemetryResponseStatus)
        : 'ok',
    ...(row.error_message ? { errorMessage: String(row.error_message) } : {}),
    category: sanitizeCategorySlug(row.matched_category, 'all'),
    ...(typeof row.category_filter === 'string' && row.category_filter.trim()
      ? { categoryFilter: sanitizeCategorySlug(row.category_filter, 'all') }
      : {}),
    intentTier:
      typeof row.intent_tier === 'string' && VALID_INTENTS.has(row.intent_tier as IntentTier)
        ? (row.intent_tier as IntentTier)
        : 'in-scope',
    executionMode:
      typeof row.execution_mode === 'string' &&
      VALID_EXEC_MODES.has(row.execution_mode as TelemetryExecutionMode)
        ? (row.execution_mode as TelemetryExecutionMode)
        : 'cloud-hybrid',
    ...(typeof row.engine_tier === 'string' &&
    VALID_ENGINE_TIERS.has(row.engine_tier as AiEngineTier)
      ? { engineTier: row.engine_tier as AiEngineTier }
      : {}),
    modelLabel: String(row.model_label || 'OffgridPWA'),
    ...(typeof row.compute_backend === 'string' &&
    VALID_BACKENDS.has(row.compute_backend as Exclude<ComputeBackend, null>)
      ? { computeBackend: row.compute_backend as Exclude<ComputeBackend, null> }
      : {}),
    ...(typeof row.routing_mode === 'string' && VALID_ROUTING.has(row.routing_mode as RoutingMode)
      ? { routingMode: row.routing_mode as RoutingMode }
      : {}),
    ...(typeof row.grounding_mode === 'string' &&
    VALID_GROUNDING.has(row.grounding_mode as GroundingMode)
      ? { groundingMode: row.grounding_mode as GroundingMode }
      : {}),
    ...(typeof row.response_length_mode === 'string' &&
    VALID_LENGTHS.has(row.response_length_mode as ResponseLengthMode)
      ? { responseLengthMode: row.response_length_mode as ResponseLengthMode }
      : {}),
    detectedLanguage: sanitizeLanguageLabel(row.detected_language),
    latencyMs: Number(row.latency_ms ?? 0),
    ...(row.tokens_generated !== null && row.tokens_generated !== undefined
      ? { tokensGenerated: Number(row.tokens_generated) }
      : {}),
    ...(row.tokens_per_sec !== null && row.tokens_per_sec !== undefined
      ? { tokensPerSec: Number(row.tokens_per_sec) }
      : {}),
    ...(row.network_bytes_used !== null && row.network_bytes_used !== undefined
      ? { networkBytesUsed: Number(row.network_bytes_used) }
      : {}),
    ...(row.top_retrieval_score !== null && row.top_retrieval_score !== undefined
      ? { topScore: Number(row.top_retrieval_score) }
      : {}),
    citedDocuments,
    ...(citations.length > 0 ? { citations } : {}),
    ...(followUpPrompts.length > 0 ? { followUpPrompts } : {}),
    ...(rating ? { feedback: rating } : {}),
    ...(row.fb_reason_category ? { feedbackReason: String(row.fb_reason_category) } : {}),
    ...(row.fb_note ? { feedbackNote: String(row.fb_note) } : {}),
    ...(row.fb_submitted_at ? { feedbackSubmittedAt: toOptionalIso(row.fb_submitted_at) } : {}),
    ...(reviewStatus ? { reviewStatus } : {}),
    ...(row.fb_review_note ? { reviewNote: String(row.fb_review_note) } : {}),
    ...(row.fb_reviewed_by_email ? { reviewedByEmail: String(row.fb_reviewed_by_email) } : {}),
    ...(row.fb_reviewed_at ? { reviewedAt: toOptionalIso(row.fb_reviewed_at) } : {}),
    originOffline: Boolean(row.origin_offline),
    failoverFromCloud: Boolean(row.failover_from_cloud),
    offlinePacksMounted: Number(row.offline_packs_mounted ?? 0),
    ...(row.kb_revision !== null && row.kb_revision !== undefined
      ? { kbRevision: Number(row.kb_revision) }
      : {}),
    ...(row.app_version ? { appVersion: String(row.app_version) } : {}),
    ...(row.device_platform ? { devicePlatform: String(row.device_platform) } : {}),
    ...(typeof row.is_installed_pwa === 'boolean'
      ? { isInstalledPwa: row.is_installed_pwa }
      : {}),
    syncedAt: toIso(row.synced_at, nowFallback),
    ...(row.user_email ? { userEmail: String(row.user_email) } : {}),
    ...(row.user_name ? { userName: String(row.user_name) } : {}),
    ...(row.user_domain ? { userDomain: String(row.user_domain) } : {}),
    ...(typeof row.auth_provider === 'string' &&
    VALID_AUTH_PROVIDERS.has(row.auth_provider as AuthProviderKind)
      ? { authProvider: row.auth_provider as AuthProviderKind }
      : {}),
  };
}

const SELECT_INTERACTION_COLUMNS = `
  ci.event_id,
  ci.thread_id,
  ci.turn_index,
  ci.user_email,
  ci.user_name,
  ci.user_domain,
  ci.auth_provider,
  ci.question_text,
  ci.category_filter,
  ci.matched_category,
  ci.detected_language,
  ci.intent_tier,
  ci.response_text,
  ci.response_status,
  ci.error_message,
  ci.cited_documents,
  ci.citations_json,
  ci.follow_up_prompts,
  ci.execution_mode,
  ci.engine_tier,
  ci.model_label,
  ci.compute_backend,
  ci.routing_mode,
  ci.grounding_mode,
  ci.response_length_mode,
  ci.latency_ms,
  ci.tokens_generated,
  ci.tokens_per_sec,
  ci.network_bytes_used,
  ci.top_retrieval_score,
  ci.origin_offline,
  ci.failover_from_cloud,
  ci.offline_packs_mounted,
  ci.kb_revision,
  ci.app_version,
  ci.device_platform,
  ci.is_installed_pwa,
  ci.asked_at,
  ci.synced_at,
  fb.rating AS fb_rating,
  fb.reason_category AS fb_reason_category,
  fb.note AS fb_note,
  fb.submitted_at AS fb_submitted_at,
  fb.review_status AS fb_review_status,
  fb.review_note AS fb_review_note,
  fb.reviewed_by_email AS fb_reviewed_by_email,
  fb.reviewed_at AS fb_reviewed_at
`;

export function createPostgresTelemetryStore(sql: Sql): TelemetryStore {
  async function fetchSingle(eventId: string): Promise<TelemetryEvent | null> {
    const cleanId = eventId.trim().slice(0, 96);
    if (!cleanId) return null;
    const rows = await sql.unsafe(
      `SELECT ${SELECT_INTERACTION_COLUMNS}
       FROM chat_interactions ci
       LEFT JOIN interaction_feedback fb ON fb.event_id = ci.event_id
       WHERE ci.event_id = $1
       LIMIT 1`,
      [cleanId]
    );
    if (rows.length === 0) return null;
    return mapInteractionRow(rows[0] as Record<string, unknown>);
  }

  return {
    getStorageBackend: () => 'postgres',

    upsertBatch: async (
      rawEvents: unknown[],
      actor?: TelemetryActor
    ): Promise<TelemetryUpsertResult> => {
      const nowIso = new Date().toISOString();
      const cleaned: TelemetryEvent[] = [];
      for (const item of rawEvents.slice(0, MAX_BATCH_EVENTS)) {
        const ev = sanitizeTelemetryEvent(item, nowIso, actor);
        if (ev) cleaned.push(ev);
      }

      if (cleaned.length === 0) {
        const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM chat_interactions`;
        return {
          accepted: 0,
          totalStored: Number(countRows[0]?.cnt ?? 0),
          syncedEventIds: [],
        };
      }

      const syncedEventIds: string[] = [];

      await sql.begin(async (tx) => {
        const q = tx as unknown as Sql;
        for (const ev of cleaned) {
          const normQ = normalizeQuestionText(ev.query);
          const citationsJson = JSON.stringify(ev.citations ?? []);
          const citedArr = ev.citedDocuments ?? [];
          const followUpsArr = ev.followUpPrompts ?? [];

          const upserted = await q`
            INSERT INTO chat_interactions (
              event_id, thread_id, turn_index,
              user_email, user_name, user_domain, auth_provider,
              question_text, question_normalized, category_filter, matched_category,
              detected_language, intent_tier,
              response_text, response_status, error_message,
              cited_documents, citations_json, follow_up_prompts,
              execution_mode, engine_tier, model_label, compute_backend,
              routing_mode, grounding_mode, response_length_mode,
              latency_ms, tokens_generated, tokens_per_sec, network_bytes_used, top_retrieval_score,
              origin_offline, failover_from_cloud, offline_packs_mounted,
              kb_revision, app_version, device_platform, is_installed_pwa,
              asked_at, synced_at, updated_at
            )
            VALUES (
              ${ev.eventId},
              ${ev.threadId ?? null},
              ${ev.turnIndex ?? 1},
              ${ev.userEmail ?? null},
              ${ev.userName ?? null},
              ${ev.userDomain ?? null},
              ${ev.authProvider ?? null},
              ${ev.query},
              ${normQ},
              ${ev.categoryFilter ?? 'all'},
              ${ev.category},
              ${ev.detectedLanguage},
              ${ev.intentTier},
              ${ev.responseText ?? null},
              ${ev.responseStatus ?? 'ok'},
              ${ev.errorMessage ?? null},
              ${citedArr}::text[],
              ${citationsJson}::text::jsonb,
              ${followUpsArr}::text[],
              ${ev.executionMode},
              ${ev.engineTier ?? null},
              ${ev.modelLabel},
              ${ev.computeBackend ?? null},
              ${ev.routingMode ?? null},
              ${ev.groundingMode ?? null},
              ${ev.responseLengthMode ?? null},
              ${ev.latencyMs},
              ${ev.tokensGenerated ?? null},
              ${ev.tokensPerSec ?? null},
              ${ev.networkBytesUsed ?? null},
              ${ev.topScore ?? null},
              ${ev.originOffline},
              ${Boolean(ev.failoverFromCloud)},
              ${ev.offlinePacksMounted ?? 0},
              ${ev.kbRevision ?? null},
              ${ev.appVersion ?? null},
              ${ev.devicePlatform ?? null},
              ${ev.isInstalledPwa ?? null},
              ${ev.timestamp}::timestamptz,
              ${nowIso}::timestamptz,
              NOW()
            )
            ON CONFLICT (event_id) DO UPDATE SET
              thread_id = COALESCE(chat_interactions.thread_id, EXCLUDED.thread_id),
              user_email = COALESCE(chat_interactions.user_email, EXCLUDED.user_email),
              user_name = COALESCE(chat_interactions.user_name, EXCLUDED.user_name),
              user_domain = COALESCE(chat_interactions.user_domain, EXCLUDED.user_domain),
              auth_provider = COALESCE(chat_interactions.auth_provider, EXCLUDED.auth_provider),
              response_text = COALESCE(EXCLUDED.response_text, chat_interactions.response_text),
              response_status = CASE
                WHEN chat_interactions.response_status = 'error' THEN 'error'
                ELSE EXCLUDED.response_status
              END,
              error_message = COALESCE(EXCLUDED.error_message, chat_interactions.error_message),
              cited_documents = CASE
                WHEN cardinality(EXCLUDED.cited_documents) > 0 THEN EXCLUDED.cited_documents
                ELSE chat_interactions.cited_documents
              END,
              citations_json = CASE
                WHEN jsonb_typeof(EXCLUDED.citations_json) = 'array'
                     AND jsonb_array_length(EXCLUDED.citations_json) > 0
                  THEN EXCLUDED.citations_json
                ELSE chat_interactions.citations_json
              END,
              follow_up_prompts = CASE
                WHEN cardinality(EXCLUDED.follow_up_prompts) > 0 THEN EXCLUDED.follow_up_prompts
                ELSE chat_interactions.follow_up_prompts
              END,
              engine_tier = COALESCE(EXCLUDED.engine_tier, chat_interactions.engine_tier),
              compute_backend = COALESCE(EXCLUDED.compute_backend, chat_interactions.compute_backend),
              routing_mode = COALESCE(EXCLUDED.routing_mode, chat_interactions.routing_mode),
              grounding_mode = COALESCE(EXCLUDED.grounding_mode, chat_interactions.grounding_mode),
              response_length_mode = COALESCE(EXCLUDED.response_length_mode, chat_interactions.response_length_mode),
              latency_ms = CASE
                WHEN EXCLUDED.latency_ms > 0 THEN EXCLUDED.latency_ms
                ELSE chat_interactions.latency_ms
              END,
              tokens_generated = COALESCE(EXCLUDED.tokens_generated, chat_interactions.tokens_generated),
              tokens_per_sec = COALESCE(EXCLUDED.tokens_per_sec, chat_interactions.tokens_per_sec),
              network_bytes_used = COALESCE(EXCLUDED.network_bytes_used, chat_interactions.network_bytes_used),
              top_retrieval_score = COALESCE(EXCLUDED.top_retrieval_score, chat_interactions.top_retrieval_score),
              origin_offline = chat_interactions.origin_offline OR EXCLUDED.origin_offline,
              failover_from_cloud = chat_interactions.failover_from_cloud OR EXCLUDED.failover_from_cloud,
              offline_packs_mounted = GREATEST(chat_interactions.offline_packs_mounted, EXCLUDED.offline_packs_mounted),
              kb_revision = COALESCE(EXCLUDED.kb_revision, chat_interactions.kb_revision),
              app_version = COALESCE(EXCLUDED.app_version, chat_interactions.app_version),
              device_platform = COALESCE(EXCLUDED.device_platform, chat_interactions.device_platform),
              is_installed_pwa = COALESCE(EXCLUDED.is_installed_pwa, chat_interactions.is_installed_pwa),
              synced_at = ${nowIso}::timestamptz,
              updated_at = NOW()
            WHERE chat_interactions.user_email IS NULL
               OR EXCLUDED.user_email IS NULL
               OR chat_interactions.user_email = EXCLUDED.user_email
            RETURNING event_id
          `;

          if (upserted.length === 0) continue;

          if (ev.feedback) {
            const fbReason = ev.feedback === 'down' ? (ev.feedbackReason ?? null) : null;
            const fbNote = ev.feedback === 'down' ? (ev.feedbackNote ?? null) : null;
            const fbSubmitted = ev.feedbackSubmittedAt ?? nowIso;
            await q`
              INSERT INTO interaction_feedback (
                event_id, rating, reason_category, note,
                submitted_by_email, submitted_by_name, submitted_offline,
                submitted_at, review_status, updated_at
              )
              VALUES (
                ${ev.eventId},
                ${ev.feedback},
                ${fbReason},
                ${fbNote},
                ${ev.userEmail ?? null},
                ${ev.userName ?? null},
                ${ev.originOffline},
                ${fbSubmitted}::timestamptz,
                'open',
                NOW()
              )
              ON CONFLICT (event_id) DO UPDATE SET
                rating = EXCLUDED.rating,
                reason_category = CASE
                  WHEN EXCLUDED.rating = 'up' THEN NULL
                  ELSE COALESCE(EXCLUDED.reason_category, interaction_feedback.reason_category)
                END,
                note = CASE
                  WHEN EXCLUDED.rating = 'up' THEN NULL
                  ELSE COALESCE(EXCLUDED.note, interaction_feedback.note)
                END,
                submitted_by_email = COALESCE(EXCLUDED.submitted_by_email, interaction_feedback.submitted_by_email),
                submitted_by_name = COALESCE(EXCLUDED.submitted_by_name, interaction_feedback.submitted_by_name),
                submitted_offline = interaction_feedback.submitted_offline OR EXCLUDED.submitted_offline,
                submitted_at = EXCLUDED.submitted_at,
                review_status = CASE
                  WHEN interaction_feedback.rating <> EXCLUDED.rating AND EXCLUDED.rating = 'down'
                    THEN 'open'
                  ELSE interaction_feedback.review_status
                END,
                updated_at = NOW()
            `;
          }

          syncedEventIds.push(ev.eventId);
        }
      });

      const totalRows = await sql`SELECT COUNT(*)::int AS cnt FROM chat_interactions`;
      return {
        accepted: syncedEventIds.length,
        totalStored: Number(totalRows[0]?.cnt ?? 0),
        syncedEventIds,
      };
    },

    getAnalytics: async (
      rawFilters?: TelemetryQueryFilters
    ): Promise<TelemetryAnalyticsSummary> => {
      const f = normalizeFilters(rawFilters);
      const whereParts: string[] = [];
      const params: Array<string | number> = [];

      const addParam = (v: string | number): string => {
        params.push(v);
        return `$${params.length}`;
      };

      if (f.filter === 'flagged') {
        whereParts.push(`fb.rating = 'down'`);
      } else if (f.filter === 'helpful') {
        whereParts.push(`fb.rating = 'up'`);
      } else if (f.filter === 'offline') {
        whereParts.push(`ci.origin_offline = TRUE`);
      } else if (f.filter === 'error') {
        whereParts.push(`ci.response_status = 'error'`);
      }

      if (f.category !== 'all') {
        whereParts.push(`ci.matched_category = ${addParam(f.category)}`);
      }
      if (f.language !== 'all') {
        whereParts.push(`ci.detected_language = ${addParam(f.language)}`);
      }
      if (f.executionMode !== 'all') {
        whereParts.push(`ci.execution_mode = ${addParam(f.executionMode)}`);
      }
      if (f.reviewStatus !== 'all') {
        whereParts.push(`fb.review_status = ${addParam(f.reviewStatus)}`);
      }
      if (f.search) {
        const pat = `%${escapeIlikePattern(f.search)}%`;
        const p = addParam(pat);
        whereParts.push(
          `(ci.question_text ILIKE ${p} ESCAPE '\\'
            OR COALESCE(ci.response_text, '') ILIKE ${p} ESCAPE '\\'
            OR COALESCE(ci.model_label, '') ILIKE ${p} ESCAPE '\\'
            OR COALESCE(ci.user_email, '') ILIKE ${p} ESCAPE '\\'
            OR COALESCE(ci.user_name, '') ILIKE ${p} ESCAPE '\\'
            OR COALESCE(fb.reason_category, '') ILIKE ${p} ESCAPE '\\'
            OR COALESCE(fb.note, '') ILIKE ${p} ESCAPE '\\'
            OR array_to_string(ci.cited_documents, ' ') ILIKE ${p} ESCAPE '\\')`
        );
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
      const countParams = [...params];
      const limitPh = addParam(f.limit);
      const offsetPh = addParam(f.offset);

      const [
        summaryRows,
        topQueryRows,
        categoryRows,
        langRows,
        modeRows,
        modelRows,
        filteredCountRows,
        pageRows,
      ] = await Promise.all([
        sql`
          SELECT
            COUNT(*)::int AS total_queries,
            COUNT(*) FILTER (WHERE NOT ci.origin_offline)::int AS online_queries,
            COUNT(*) FILTER (WHERE ci.origin_offline)::int AS offline_queries,
            COUNT(*) FILTER (WHERE ci.response_status = 'error')::int AS error_count,
            COUNT(DISTINCT ci.user_email) FILTER (WHERE ci.user_email IS NOT NULL)::int AS unique_users,
            COALESCE(ROUND(AVG(ci.latency_ms) FILTER (WHERE ci.latency_ms > 0))::int, 0) AS avg_latency_ms,
            COUNT(*) FILTER (WHERE fb.rating = 'up')::int AS helpful_count,
            COUNT(*) FILTER (WHERE fb.rating = 'down')::int AS flagged_count,
            COUNT(*) FILTER (
              WHERE fb.rating = 'down' AND fb.review_status IN ('open', 'in_review')
            )::int AS open_flagged_count,
            MAX(GREATEST(ci.updated_at, COALESCE(fb.updated_at, ci.updated_at))) AS latest_updated_at
          FROM chat_interactions ci
          LEFT JOIN interaction_feedback fb ON fb.event_id = ci.event_id
        `,
        sql`
          SELECT
            (ARRAY_AGG(ci.question_text ORDER BY ci.asked_at DESC))[1] AS display_query,
            COUNT(*)::int AS cnt,
            COUNT(*) FILTER (WHERE fb.rating = 'down')::int AS flagged_cnt
          FROM chat_interactions ci
          LEFT JOIN interaction_feedback fb ON fb.event_id = ci.event_id
          GROUP BY ci.question_normalized
          ORDER BY cnt DESC, flagged_cnt DESC
          LIMIT 10
        `,
        sql`
          SELECT matched_category AS category, COUNT(*)::int AS cnt
          FROM chat_interactions
          GROUP BY matched_category
          ORDER BY cnt DESC
        `,
        sql`
          SELECT detected_language AS language, COUNT(*)::int AS cnt
          FROM chat_interactions
          GROUP BY detected_language
          ORDER BY cnt DESC
        `,
        sql`
          SELECT
            execution_mode AS mode,
            COUNT(*)::int AS cnt,
            COALESCE(ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int, 0) AS avg_lat
          FROM chat_interactions
          GROUP BY execution_mode
          ORDER BY cnt DESC
        `,
        sql`
          SELECT
            model_label AS model,
            COUNT(*)::int AS cnt,
            COALESCE(ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int, 0) AS avg_lat
          FROM chat_interactions
          GROUP BY model_label
          ORDER BY cnt DESC
          LIMIT 8
        `,
        sql.unsafe(
          `SELECT COUNT(*)::int AS cnt
           FROM chat_interactions ci
           LEFT JOIN interaction_feedback fb ON fb.event_id = ci.event_id
           ${whereSql}`,
          countParams
        ),
        sql.unsafe(
          `SELECT ${SELECT_INTERACTION_COLUMNS}
           FROM chat_interactions ci
           LEFT JOIN interaction_feedback fb ON fb.event_id = ci.event_id
           ${whereSql}
           ORDER BY ci.asked_at DESC, ci.id DESC
           LIMIT ${limitPh} OFFSET ${offsetPh}`,
          params
        ),
      ]);

      const s = (summaryRows[0] ?? {}) as Record<string, unknown>;
      const totalQueries = Number(s.total_queries ?? 0);
      const helpfulCount = Number(s.helpful_count ?? 0);
      const flaggedCount = Number(s.flagged_count ?? 0);
      const totalRated = helpfulCount + flaggedCount;
      const helpfulRatePct =
        totalRated > 0 ? Number(((helpfulCount / totalRated) * 100).toFixed(1)) : null;
      const filteredCount = Number(filteredCountRows[0]?.cnt ?? 0);
      const events = pageRows.map((r) => mapInteractionRow(r as Record<string, unknown>));

      return {
        totalQueries,
        filteredCount,
        uniqueUsers: Number(s.unique_users ?? 0),
        onlineQueries: Number(s.online_queries ?? 0),
        offlineSyncedQueries: Number(s.offline_queries ?? 0),
        errorCount: Number(s.error_count ?? 0),
        avgLatencyMs: Number(s.avg_latency_ms ?? 0),
        helpfulCount,
        flaggedCount,
        openFlaggedCount: Number(s.open_flagged_count ?? 0),
        helpfulRatePct,
        topQueries: topQueryRows.map((r) => ({
          query: String(r.display_query || ''),
          count: Number(r.cnt ?? 0),
          flaggedCount: Number(r.flagged_cnt ?? 0),
        })),
        byCategory: categoryRows.map((r) => ({
          category: String(r.category || 'all'),
          count: Number(r.cnt ?? 0),
        })),
        byLanguage: langRows.map((r) => ({
          language: String(r.language || 'English'),
          count: Number(r.cnt ?? 0),
        })),
        byExecutionMode: modeRows.map((r) => ({
          mode: r.mode as TelemetryExecutionMode,
          count: Number(r.cnt ?? 0),
          avgLatencyMs: Number(r.avg_lat ?? 0),
        })),
        byModel: modelRows.map((r) => ({
          model: String(r.model || 'Unknown'),
          count: Number(r.cnt ?? 0),
          avgLatencyMs: Number(r.avg_lat ?? 0),
        })),
        events,
        limit: f.limit,
        offset: f.offset,
        hasMore: f.offset + events.length < filteredCount,
        storageBackend: 'postgres',
        updatedAt: toIso(s.latest_updated_at, new Date().toISOString()),
      };
    },

    getEventById: fetchSingle,

    updateFeedbackReview: async (
      eventId: string,
      update: FeedbackReviewUpdate
    ): Promise<TelemetryEvent | null> => {
      const cleanId = eventId.trim().slice(0, 96);
      if (!cleanId) return null;
      const cleanNote =
        typeof update.reviewNote === 'string' && update.reviewNote.trim()
          ? update.reviewNote.trim().slice(0, 1000)
          : null;
      const reviewer = update.reviewerEmail.trim().toLowerCase().slice(0, 254);

      const updated = await sql`
        UPDATE interaction_feedback
        SET review_status = ${update.reviewStatus},
            review_note = ${cleanNote},
            reviewed_by_email = ${reviewer},
            reviewed_at = NOW(),
            updated_at = NOW()
        WHERE event_id = ${cleanId}
        RETURNING event_id
      `;
      if (updated.length === 0) return null;
      return fetchSingle(cleanId);
    },

    reset: async (): Promise<void> => {
      await sql`TRUNCATE TABLE interaction_feedback, chat_interactions RESTART IDENTITY`;
    },
  };
}
