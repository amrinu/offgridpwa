import type http from 'node:http';
import {
  buildHybridPromptPayload,
  enforceGuardrailCompleteness,
  OUT_OF_SCOPE_MAX_OUTPUT_TOKENS,
  type DomainScopeContext,
} from '../src/worker/intentGuardrail';
import {
  expandContextualQuery,
  extractRagMetadata,
  GLOBAL_LANGUAGE_OPTIONS,
  HybridKnowledgeRetriever,
} from '../src/worker/retrievalEngine';
import { DEFAULT_ASSISTANT_SETTINGS } from '../src/storage/chatStore';
import type {
  AssistantSettings,
  ChatTurnHistoryItem,
  ChatTurnTelemetry,
  HybridChatApiRequest,
  LanguageMode,
  TopicCategoryId,
} from '../src/types';
import {
  createCloudStreamGenerator,
  formatPublicCloudModelLabel,
  resolveAiProviderConfig,
  type CloudStreamChunk,
  type CloudStreamGeneratorFn,
  type ResolvedAiProviderConfig,
} from './aiProvider';
import type { AdminKnowledgeStore } from './adminStore';
import { defaultLogger } from './logger';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { parseSafeJson } from './safeJson';
import type { TelemetryActor, TelemetryStore } from './telemetryStore';

export { formatPublicCloudModelLabel, type CloudStreamChunk, type CloudStreamGeneratorFn };

const MAX_BODY_BYTES = 24 * 1024;
const MAX_QUERY_CHARS = 1200;
const MAX_OFFTOPIC_TRACKER_ENTRIES = 16_384;
const VALID_LANGUAGE_MODES = new Set<LanguageMode>(GLOBAL_LANGUAGE_OPTIONS.map((o) => o.mode));

export interface HybridChatHandlerOptions {
  env?: NodeJS.ProcessEnv;
  aiConfig?: ResolvedAiProviderConfig;
  cloudStreamFn?: CloudStreamGeneratorFn;
  adminStore?: AdminKnowledgeStore;
  telemetryStore?: TelemetryStore;
  onTelemetryRecorded?: () => void;
}

export interface HybridChatController {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    principalEmail: string,
    actor?: TelemetryActor
  ) => Promise<void>;
  abortAll: () => void;
}

async function readBoundedJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(
          Object.assign(new Error('Request payload exceeds 24 KB limit'), { statusCode: 413 })
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(parseSafeJson(raw));
      } catch (err) {
        if (err && typeof err === 'object' && 'statusCode' in err) {
          reject(err);
          return;
        }
        reject(Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sanitizeHybridRequest(raw: unknown): HybridChatApiRequest {
  if (!raw || typeof raw !== 'object') {
    throw Object.assign(new Error('Invalid chat payload'), { statusCode: 400 });
  }
  const obj = raw as Record<string, unknown>;
  const query = typeof obj.query === 'string' ? obj.query.trim() : '';
  if (!query) {
    throw Object.assign(new Error('Query must not be empty'), { statusCode: 400 });
  }
  if (query.length > MAX_QUERY_CHARS) {
    throw Object.assign(
      new Error(`Query exceeds maximum length of ${MAX_QUERY_CHARS} characters`),
      { statusCode: 400 }
    );
  }

  const rawHistory = Array.isArray(obj.chatHistory) ? obj.chatHistory.slice(-6) : [];
  const chatHistory: ChatTurnHistoryItem[] = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if ((rec.role === 'user' || rec.role === 'assistant') && typeof rec.content === 'string') {
      const trimmed = rec.content.trim().slice(0, 450);
      if (trimmed) {
        chatHistory.push({ role: rec.role, content: trimmed });
      }
    }
  }

  const rawSettings =
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Partial<AssistantSettings>)
      : {};
  const settings: AssistantSettings = {
    routingMode: rawSettings.routingMode === 'local-only' ? 'local-only' : 'hybrid-auto',
    groundingMode:
      rawSettings.groundingMode === 'strict-sop' ||
      rawSettings.groundingMode === 'conversational'
        ? rawSettings.groundingMode
        : DEFAULT_ASSISTANT_SETTINGS.groundingMode,
    languageMode:
      typeof rawSettings.languageMode === 'string' &&
      VALID_LANGUAGE_MODES.has(rawSettings.languageMode as LanguageMode)
        ? (rawSettings.languageMode as LanguageMode)
        : 'auto',
    temperature:
      typeof rawSettings.temperature === 'number' &&
      rawSettings.temperature >= 0 &&
      rawSettings.temperature <= 1
        ? rawSettings.temperature
        : DEFAULT_ASSISTANT_SETTINGS.temperature,
    responseLength:
      rawSettings.responseLength === 'concise' || rawSettings.responseLength === 'detailed'
        ? rawSettings.responseLength
        : 'standard',
    showCitations:
      typeof rawSettings.showCitations === 'boolean' ? rawSettings.showCitations : true,
    customContextNote:
      typeof rawSettings.customContextNote === 'string'
        ? rawSettings.customContextNote.slice(0, 280)
        : '',
  };

  const rawCat = typeof obj.categoryFilter === 'string' ? obj.categoryFilter.trim().toLowerCase() : '';
  const categoryFilter: TopicCategoryId =
    rawCat && /^[a-z0-9][a-z0-9-]{0,47}$/.test(rawCat) ? rawCat : 'all';

  const requestId =
    typeof obj.requestId === 'string' && obj.requestId.trim()
      ? obj.requestId.replace(/[\r\n\0]/g, '').trim().slice(0, 96)
      : undefined;
  const threadId =
    typeof obj.threadId === 'string' && obj.threadId.trim()
      ? obj.threadId.replace(/[\r\n\0]/g, '').trim().slice(0, 96)
      : undefined;
  const turnIndex =
    typeof obj.turnIndex === 'number' && Number.isFinite(obj.turnIndex) && obj.turnIndex >= 1
      ? Math.min(10_000, Math.round(obj.turnIndex))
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

  return {
    ...(requestId ? { requestId } : {}),
    ...(threadId ? { threadId } : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
    query,
    chatHistory,
    settings,
    categoryFilter,
    opfsShardsMounted:
      typeof obj.opfsShardsMounted === 'number'
        ? Math.max(0, Math.min(50, Math.floor(obj.opfsShardsMounted)))
        : 0,
    opfsFastPackMounted: Boolean(obj.opfsFastPackMounted),
    ...(appVersion ? { appVersion } : {}),
    ...(devicePlatform ? { devicePlatform } : {}),
    ...(isInstalledPwa !== undefined ? { isInstalledPwa } : {}),
  };
}

export function createHybridChatController(
  options: HybridChatHandlerOptions = {}
): HybridChatController {
  const env = options.env ?? process.env;
  const aiConfig = options.aiConfig ?? resolveAiProviderConfig(env);
  const adminStore = options.adminStore;
  const telemetryStore = options.telemetryStore;
  const onTelemetryRecorded = options.onTelemetryRecorded;

  const retriever = new HybridKnowledgeRetriever(
    adminStore ? adminStore.getActiveSections() : undefined
  );
  let syncedRevision = adminStore ? adminStore.getRevision() : 0;

  const rateLimitPerMin = Math.max(2, Number(env.HYBRID_RATE_LIMIT_PER_MIN || 24));
  const rateLimiter = new SlidingWindowRateLimiter({
    windowMs: 60_000,
    maxBuckets: 16_384,
  });
  const offTopicTracker = new Map<string, { count: number; updatedAt: number }>();
  const activeControllers = new Set<AbortController>();

  const hasCloudStream = Boolean(options.cloudStreamFn) || aiConfig.cloudAvailable;
  const streamGenerator = options.cloudStreamFn ?? createCloudStreamGenerator(aiConfig, env);

  const updateOffTopicCount = (principal: string, isOffTopic: boolean): number => {
    const now = Date.now();
    if (offTopicTracker.size >= MAX_OFFTOPIC_TRACKER_ENTRIES) {
      const cutoff = now - 10 * 60_000;
      for (const [k, v] of offTopicTracker) {
        if (v.updatedAt < cutoff) offTopicTracker.delete(k);
      }
      if (offTopicTracker.size >= MAX_OFFTOPIC_TRACKER_ENTRIES) {
        const oldest = offTopicTracker.keys().next().value;
        if (oldest !== undefined) offTopicTracker.delete(oldest);
      }
    }
    const prev = offTopicTracker.get(principal)?.count ?? 0;
    const next = isOffTopic ? prev + 1 : 0;
    offTopicTracker.set(principal, { count: next, updatedAt: now });
    return next;
  };

  return {
    abortAll: () => {
      for (const ctrl of Array.from(activeControllers)) {
        try {
          ctrl.abort(new Error('Server shutting down'));
        } catch {
          // Ignore
        }
      }
      activeControllers.clear();
    },

    handleRequest: async (req, res, principalEmail, actor) => {
      const t0 = performance.now();
      const principal = principalEmail || 'anonymous';
      const rate = rateLimiter.consume(principal, rateLimitPerMin);
      if (!rate.allowed) {
        const payload = JSON.stringify({
          error: 'Too Many Requests',
          message: 'Rate limit reached for Cloud AI. Retry shortly or use offline mode.',
        });
        res.writeHead(429, {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': String(rate.retryAfterSec),
          'Cache-Control': 'no-store',
        });
        res.end(payload);
        return;
      }

      if (!hasCloudStream) {
        res.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: 'Cloud AI Disabled',
            message: 'Server is running in offline-only mode. Use the on-device assistant.',
            provider: 'offline-only',
            fallbackToLocal: true,
          })
        );
        return;
      }

      let chatReq: HybridChatApiRequest;
      try {
        const rawBody = await readBoundedJsonBody(req);
        chatReq = sanitizeHybridRequest(rawBody);
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode: number }).statusCode)
            : 400;
        const msg = err instanceof Error ? err.message : 'Bad Request';
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: msg }));
        return;
      }

      if (adminStore && adminStore.getRevision() !== syncedRevision) {
        retriever.updateSections(adminStore.getActiveSections());
        syncedRevision = adminStore.getRevision();
      }

      const adminCfg = adminStore ? adminStore.getConfig() : null;
      const branding = adminStore ? adminStore.getBranding() : null;
      const categories = adminStore ? adminStore.getCategories() : undefined;

      const scope: DomainScopeContext = {
        appName: branding?.appName,
        organizationName: branding?.organizationName,
        categories,
        sections: retriever.getSections(),
        allowedDomainTags: adminCfg?.allowedDomainTags,
        guardrailMode: adminCfg?.guardrailMode,
      };

      const expandedQuery = expandContextualQuery(chatReq.query, chatReq.chatHistory, scope);
      const ranked = retriever.search(expandedQuery, chatReq.categoryFilter, null, 3);
      const ragMeta = extractRagMetadata({
        query: chatReq.query,
        expandedQuery,
        ranked,
        settings: chatReq.settings,
        chatHistory: chatReq.chatHistory,
        scope,
      });

      const consecutiveOffTopic = updateOffTopicCount(
        principal,
        ragMeta.intentTier === 'out-of-scope'
      );

      const promptPayload = buildHybridPromptPayload({
        query: chatReq.query,
        chatHistory: chatReq.chatHistory,
        settings: chatReq.settings,
        intentTier: ragMeta.intentTier,
        detectedLanguage: ragMeta.detectedLanguage,
        isPolicyRelevant: ragMeta.isPolicyRelevant,
        ragContextBlock: ragMeta.ragContextBlock,
        consecutiveOffTopicCount: consecutiveOffTopic,
        guardrailMode: adminCfg?.guardrailMode,
        customPersonaNote: adminCfg?.customPersonaNote,
        scope,
      });

      const configuredCap = adminCfg
        ? adminCfg.offTopicTokenCap
        : OUT_OF_SCOPE_MAX_OUTPUT_TOKENS;
      const effectiveMaxOutputTokens =
        ragMeta.intentTier === 'out-of-scope'
          ? Math.min(promptPayload.maxOutputTokens, configuredCap)
          : promptPayload.maxOutputTokens;

      const abortCtrl = new AbortController();
      activeControllers.add(abortCtrl);
      const timeoutMs = Math.max(5_000, Math.min(45_000, Number(env.CLOUD_AI_TIMEOUT_MS || 15_000)));
      const timeoutId = setTimeout(() => abortCtrl.abort(), timeoutMs);
      res.on('close', () => {
        if (!res.writableEnded) {
          abortCtrl.abort();
        }
      });

      let headersFlushed = false;
      let accumulated = '';
      let reportedTokens: number | undefined;
      let resolvedModel = aiConfig.primaryModel;
      let sseBytesWritten = 0;
      let firstTokenAt: number | null = null;

      const writeSse = (obj: unknown) => {
        if (res.destroyed || res.writableEnded) return;
        if (!headersFlushed) {
          headersFlushed = true;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
        }
        const frame = `data: ${JSON.stringify(obj)}\n\n`;
        sseBytesWritten += Buffer.byteLength(frame);
        res.write(frame);
      };

      try {
        for await (const chunk of streamGenerator({
          systemInstruction: promptPayload.systemInstruction,
          contents: promptPayload.contents,
          maxOutputTokens: effectiveMaxOutputTokens,
          temperature: promptPayload.temperature,
          signal: abortCtrl.signal,
        })) {
          if (chunk.modelVersion) {
            resolvedModel = chunk.modelVersion;
          }
          if (chunk.candidatesTokenCount !== undefined) {
            reportedTokens = chunk.candidatesTokenCount;
          }
          if (chunk.textDelta) {
            accumulated += chunk.textDelta;
            // Do not flush HTTP 200 SSE headers on leading whitespace-only chunks so empty cloud streams fail over cleanly with HTTP 503
            if (accumulated.trim().length > 0) {
              if (firstTokenAt === null) {
                firstTokenAt = performance.now();
              }
              writeSse({
                type: 'delta',
                delta: headersFlushed ? chunk.textDelta : accumulated,
                content: accumulated,
              });
            }
          }
        }

        if (!accumulated.trim()) {
          throw new Error('Cloud AI provider returned an empty response');
        }

        const finalAnswer = enforceGuardrailCompleteness(
          accumulated,
          ragMeta.intentTier,
          ragMeta.detectedLanguage,
          scope
        );

        const totalLatencyMs = Math.max(1, Math.round(performance.now() - t0));
        const decodeSec = Math.max(0.08, (performance.now() - (firstTokenAt ?? t0)) / 1000);
        const rawTokenCount =
          reportedTokens ??
          Math.max(1, Math.round(finalAnswer.split(/\s+/).filter(Boolean).length * 1.25));
        const tokensGenerated =
          ragMeta.intentTier === 'out-of-scope'
            ? Math.min(OUT_OF_SCOPE_MAX_OUTPUT_TOKENS, rawTokenCount)
            : rawTokenCount;
        const tokensPerSec = Number((tokensGenerated / decodeSec).toFixed(1));

        const activeProviderKind =
          aiConfig.activeProvider === 'offline-only' ? 'gemini' : aiConfig.activeProvider;
        const modelLabel = formatPublicCloudModelLabel(activeProviderKind, resolvedModel);

        const telemetry: ChatTurnTelemetry = {
          engineTier: 'cloud-ai',
          modelLabel,
          computeBackend: 'cloud-api',
          latencyMs: totalLatencyMs,
          tokensGenerated,
          tokensPerSec,
          networkBytesUsed: sseBytesWritten + Buffer.byteLength(chatReq.query),
          offlineVerified: false,
          opfsShardsMounted: chatReq.opfsShardsMounted,
          opfsFastPackMounted: chatReq.opfsFastPackMounted,
          topScore: ragMeta.topScore,
          detectedLanguage: ragMeta.detectedLanguage,
          intentTier: ragMeta.intentTier,
          failoverFromCloud: false,
        };

        writeSse({
          type: 'done',
          answerMarkdown: finalAnswer,
          citations: ragMeta.citations,
          followUpPrompts: ragMeta.followUpPrompts,
          telemetry,
        });
        res.end();

        if (telemetryStore && chatReq.requestId) {
          const nowIso = new Date().toISOString();
          void Promise.resolve(
            telemetryStore.upsertBatch(
              [
                {
                  eventId: chatReq.requestId,
                  threadId: chatReq.threadId,
                  turnIndex: chatReq.turnIndex,
                  timestamp: nowIso,
                  query: chatReq.query,
                  responseText: finalAnswer,
                  responseStatus: ragMeta.intentTier === 'out-of-scope' ? 'refused' : 'ok',
                  category: ragMeta.citations[0]?.category ?? chatReq.categoryFilter,
                  categoryFilter: chatReq.categoryFilter,
                  intentTier: ragMeta.intentTier,
                  executionMode: 'cloud-hybrid',
                  engineTier: 'cloud-ai',
                  modelLabel: telemetry.modelLabel,
                  computeBackend: 'cloud-api',
                  routingMode: chatReq.settings.routingMode,
                  groundingMode: chatReq.settings.groundingMode,
                  responseLengthMode: chatReq.settings.responseLength,
                  detectedLanguage: ragMeta.detectedLanguage,
                  latencyMs: totalLatencyMs,
                  tokensGenerated,
                  tokensPerSec,
                  networkBytesUsed: telemetry.networkBytesUsed,
                  topScore: ragMeta.topScore,
                  citedDocuments: ragMeta.citations.map((c) => c.documentCode),
                  citations: ragMeta.citations.map((c) => ({
                    sectionId: c.sectionId,
                    documentCode: c.documentCode,
                    sectionCode: c.sectionCode,
                    sectionTitle: c.sectionTitle,
                    category: c.category,
                    score: c.score,
                  })),
                  followUpPrompts: ragMeta.followUpPrompts,
                  originOffline: false,
                  failoverFromCloud: false,
                  offlinePacksMounted: chatReq.opfsShardsMounted,
                  kbRevision: adminStore ? adminStore.getRevision() : undefined,
                  appVersion: chatReq.appVersion || adminStore?.getSystemRelease().version,
                  devicePlatform: chatReq.devicePlatform,
                  isInstalledPwa: chatReq.isInstalledPwa,
                },
              ],
              actor ?? { email: principalEmail }
            )
          )
            .then((result) => {
              if (result && result.accepted > 0) {
                onTelemetryRecorded?.();
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        defaultLogger.warn('hybrid_chat_cloud_error', { error: err });
        const safeClientMessage = 'Cloud AI temporarily unavailable. Falling back to local assistant.';
        if (!headersFlushed && !res.headersSent) {
          res.writeHead(503, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(
            JSON.stringify({
              error: 'Cloud AI Unavailable',
              message: safeClientMessage,
              fallbackToLocal: true,
            })
          );
        } else if (!res.writableEnded) {
          writeSse({
            type: 'error',
            message: safeClientMessage,
            fallbackToLocal: true,
          });
          res.end();
        }
      } finally {
        clearTimeout(timeoutId);
        activeControllers.delete(abortCtrl);
      }
    },
  };
}
