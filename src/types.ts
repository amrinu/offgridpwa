export type TopicCategoryId = string;

export interface TopicCategory {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  keywords?: string[];
  followUpPrompts?: string[];
}

export type ThemeMode = 'light' | 'dark' | 'system';

export type PolicyStatus = 'active' | 'superseded' | 'draft';

export interface PolicySection {
  id: string;
  category: string;
  categoryLabel: string;
  documentCode: string;
  documentTitle: string;
  sectionCode: string;
  sectionTitle: string;
  effectiveDate: string;
  policyStatus?: PolicyStatus;
  supersededBy?: string;
  supersedes?: string[];
  verbatimClauses?: string[];
  summary: string;
  keyRules: string[];
  fieldChecklist: string[];
  exceptionsAndEdgeCases: string[];
  searchKeywords: string[];
  fullMarkdown: string;
  enabled?: boolean;
  isCustom?: boolean;
  updatedAt?: string;
}

export interface CitationRef {
  sectionId: string;
  category: string;
  categoryLabel: string;
  documentCode: string;
  sectionCode: string;
  sectionTitle: string;
  effectiveDate?: string;
  policyStatus?: PolicyStatus;
  verbatimClause?: string;
  score: number;
  lexicalScore: number;
  semanticScore: number | null;
  excerpt: string;
}

export type LocalAiEngineTier = 'not-downloaded' | 'gemma-3-local';
export type AiEngineTier = LocalAiEngineTier | 'cloud-ai';
export type ComputeBackend = 'webgpu' | 'wasm' | 'cloud-api' | null;

export type AiProviderKind = 'auto' | 'offline-only' | 'gemini' | 'vertex' | 'openai-compatible';

export interface AiProviderStatus {
  configuredProvider: AiProviderKind;
  activeProvider: Exclude<AiProviderKind, 'auto'>;
  cloudAvailable: boolean;
  modelLabel: string;
}

export type RoutingMode = 'hybrid-auto' | 'local-only';
export type IntentTier = 'in-scope' | 'smalltalk' | 'out-of-scope';
export type GroundingMode = 'factual-rag' | 'strict-sop' | 'conversational';
export type GuardrailMode = 'warm-smart-pivot' | 'strict-refusal' | 'open';

export type LanguageMode =
  | 'auto'
  | 'en'
  | 'es'
  | 'fr'
  | 'de'
  | 'pt'
  | 'id'
  | 'fil'
  | 'ar'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'hi'
  | 'vi'
  | 'sw';

export type DetectedLanguageLabel = string;
export type ResponseLengthMode = 'concise' | 'standard' | 'detailed';

export type TelemetryExecutionMode = 'cloud-hybrid' | 'local-offline' | 'auto-failover';
export type TelemetryFeedbackRating = 'up' | 'down';
export type TelemetryResponseStatus = 'ok' | 'error' | 'refused';
export type FeedbackReviewStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type StorageBackendKind = 'postgres' | 'local-file' | 'memory';

export interface TelemetryCitationSummary {
  sectionId: string;
  documentCode: string;
  sectionCode: string;
  sectionTitle: string;
  category?: string;
  score?: number;
}

export type AuthProviderKind = 'oidc' | 'google-oauth' | 'cloud-iap' | 'local-dev';

export interface AuthUserProfile {
  sub: string;
  email: string;
  name: string;
  givenName?: string;
  hd: string;
  avatarUrl?: string;
  avatarDataUrl?: string;
  authProvider: AuthProviderKind;
}

export interface TelemetryEvent {
  eventId: string;
  threadId?: string;
  turnIndex?: number;
  timestamp: string;
  query: string;
  responseText?: string;
  responseStatus?: TelemetryResponseStatus;
  errorMessage?: string;
  category: TopicCategoryId;
  categoryFilter?: TopicCategoryId;
  intentTier: IntentTier;
  executionMode: TelemetryExecutionMode;
  engineTier?: AiEngineTier;
  modelLabel: string;
  computeBackend?: ComputeBackend;
  routingMode?: RoutingMode;
  groundingMode?: GroundingMode;
  responseLengthMode?: ResponseLengthMode;
  detectedLanguage: DetectedLanguageLabel;
  latencyMs: number;
  tokensGenerated?: number;
  tokensPerSec?: number;
  networkBytesUsed?: number;
  topScore?: number;
  citedDocuments: string[];
  citations?: TelemetryCitationSummary[];
  followUpPrompts?: string[];
  feedback?: TelemetryFeedbackRating;
  feedbackReason?: string;
  feedbackNote?: string;
  feedbackSubmittedAt?: string;
  reviewStatus?: FeedbackReviewStatus;
  reviewNote?: string;
  reviewedByEmail?: string;
  reviewedAt?: string;
  originOffline: boolean;
  failoverFromCloud?: boolean;
  offlinePacksMounted?: number;
  kbRevision?: number;
  appVersion?: string;
  devicePlatform?: string;
  isInstalledPwa?: boolean;
  syncedAt?: string;
  userEmail?: string;
  userName?: string;
  userDomain?: string;
  authProvider?: AuthProviderKind;
}

export interface TelemetryQueryFilters {
  filter?: 'all' | 'flagged' | 'helpful' | 'offline' | 'error';
  category?: TopicCategoryId;
  language?: string;
  executionMode?: TelemetryExecutionMode | 'all';
  reviewStatus?: FeedbackReviewStatus | 'all';
  search?: string;
  limit?: number;
  offset?: number;
}

export interface TelemetryAnalyticsSummary {
  totalQueries: number;
  filteredCount?: number;
  uniqueUsers?: number;
  onlineQueries: number;
  offlineSyncedQueries: number;
  errorCount?: number;
  avgLatencyMs?: number;
  helpfulCount: number;
  flaggedCount: number;
  openFlaggedCount?: number;
  helpfulRatePct: number | null;
  topQueries: Array<{ query: string; count: number; flaggedCount: number }>;
  byCategory: Array<{ category: string; count: number }>;
  byLanguage: Array<{ language: string; count: number }>;
  byExecutionMode?: Array<{ mode: TelemetryExecutionMode; count: number; avgLatencyMs: number }>;
  byModel?: Array<{ model: string; count: number; avgLatencyMs: number }>;
  events: TelemetryEvent[];
  limit?: number;
  offset?: number;
  hasMore?: boolean;
  storageBackend?: StorageBackendKind;
  updatedAt: string;
}

export interface AssistantSettings {
  routingMode: RoutingMode;
  groundingMode: GroundingMode;
  languageMode: LanguageMode;
  temperature: number;
  responseLength: ResponseLengthMode;
  showCitations: boolean;
  customContextNote: string;
}

export interface ChatTurnHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatTurnTelemetry {
  engineTier: AiEngineTier;
  modelLabel: string;
  computeBackend: ComputeBackend;
  latencyMs: number;
  tokensGenerated: number;
  tokensPerSec: number;
  networkBytesUsed: number;
  offlineVerified: boolean;
  opfsShardsMounted: number;
  opfsFastPackMounted: boolean;
  topScore: number;
  detectedLanguage: DetectedLanguageLabel;
  intentTier?: IntentTier;
  failoverFromCloud?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  isStreaming?: boolean;
  citations?: CitationRef[];
  followUpPrompts?: string[];
  telemetry?: ChatTurnTelemetry;
  feedback?: TelemetryFeedbackRating;
  feedbackReason?: string;
  feedbackNote?: string;
}

export interface ChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  categoryFilter: TopicCategoryId;
  messages: ChatMessage[];
}

export interface StarterPromptItem {
  id: string;
  category: string;
  badge: string;
  title: string;
  language: string;
  prompt: string;
}

export interface BrandingConfig {
  appName: string;
  organizationName: string;
  welcomeHeadline: string;
  welcomeSubtitle: string;
  primaryColor: string;
  defaultTheme: ThemeMode;
  logoDataUrl: string | null;
  broadcastBanner: string;
  footerDisclaimer: string;
  starterPrompts: StarterPromptItem[];
  revision: number;
  updatedAt: string;
}

export interface ShardMetadata {
  shardId: number;
  categoryId: string;
  fileName: string;
  title: string;
  shortLabel: string;
  coverageSummary: string;
  byteLength: number;
  recordCount: number;
  revision?: number;
  sha256Prefix?: string;
}

export interface KbManifest {
  version: string;
  corpusTitle: string;
  fastPackBytes: number;
  totalCorpusBytes: number;
  shardCount: number;
  shardBytes: number;
  categoriesCovered: string[];
  shards: ShardMetadata[];
}

export interface OpfsVaultState {
  supported: boolean;
  persisted: boolean;
  fastPackSynced: boolean;
  fastPackBytes: number;
  fastPackSyncedAt: string | null;
  syncedShards: number[];
  staleShards?: number[];
  shardRevisions?: Record<number, number>;
  totalSyncedShardBytes: number;
  quotaUsageBytes: number;
  quotaTotalBytes: number;
  syncingMode: 'idle' | 'fast' | 'full-vault' | 'single-shard';
  currentShardIndex: number | null;
  progressBytes: number;
  targetBytes: number;
  throughputMBps: number;
  error: string | null;
}

export interface OpfsShardSample {
  fileName: string;
  byteSize: number;
  headerBanner: string;
  sampleRecords: Array<{
    recordId: string;
    dateOrStatus: string;
    category: string;
    sizeLabel: string;
    documentHeading: string;
    summaryNote: string;
  }>;
}

export interface GemmaResumeState {
  hasPartialDownload: boolean;
  completedShards: number;
  totalShards: number;
  downloadedBytes: number;
  totalBytes: number;
  remainingBytes: number;
}

export interface AiModelState {
  tier: LocalAiEngineTier;
  status: 'not-downloaded' | 'downloading' | 'paused' | 'initializing' | 'neural-ready' | 'error';
  computeBackend: ComputeBackend;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  statusText: string;
  embeddingDim: number | null;
  indexedChunks: number;
  cachedInBrowser: boolean;
  resumeState?: GemmaResumeState;
  error: string | null;
}

export interface HybridChatApiRequest {
  requestId?: string;
  threadId?: string;
  turnIndex?: number;
  query: string;
  chatHistory: ChatTurnHistoryItem[];
  settings: AssistantSettings;
  categoryFilter: TopicCategoryId;
  opfsShardsMounted: number;
  opfsFastPackMounted: boolean;
  appVersion?: string;
  devicePlatform?: string;
  isInstalledPwa?: boolean;
}

export type AdminAuthMode = 'bypass-prepared' | 'iap-rbac' | 'db-rbac' | 'session-token';
export type AdminRole = 'super_admin' | 'editor' | 'auditor';

export interface AdminUserRecord {
  email: string;
  displayName: string;
  role: AdminRole;
  isActive: boolean;
  isSeed: boolean;
  department?: string;
  notes?: string;
  assignedByEmail: string;
  createdAt: string;
  updatedAt: string;
  lastAdminAccessAt?: string | null;
}

export interface AdminAuditLogEntry {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface AdminSessionInfo {
  authenticated: boolean;
  canAccessAdmin?: boolean;
  loginRequired: boolean;
  authMode: AdminAuthMode;
  role: AdminRole;
  operatorEmail: string | null;
  operatorName?: string | null;
  authProvider?: AuthProviderKind;
  storageBackend?: StorageBackendKind;
  activeAdminCount?: number;
  preparedProviders: string[];
  rbacMatrix: Array<{
    role: AdminRole;
    label: string;
    permissions: string;
  }>;
}

export interface AdminGovernanceConfig {
  corpusVersion: string;
  organizationBanner: string;
  defaultRoutingMode: RoutingMode;
  guardrailMode: GuardrailMode;
  offTopicTokenCap: number;
  allowedDomainTags: string[];
  customPersonaNote?: string;
  updatedAt: string;
}

export type UpdatePlaneId = 'system' | 'shell' | 'kb' | 'branding' | 'vault' | 'model';
export type ReleaseBumpType = 'initial' | 'patch' | 'minor' | 'major';

export interface PwaChangelogEntry {
  id: string;
  revision: number;
  version?: string;
  releaseType?: ReleaseBumpType;
  plane: UpdatePlaneId | 'config';
  timestamp: string;
  title: string;
  summary: string;
  highlights?: string[];
  affectedItems: string[];
}

export interface PwaUpdateManifest {
  generatedAt: string;
  shell: {
    appVersion: string;
    buildId: string;
    releaseType: ReleaseBumpType;
    releasedAt: string;
    title: string;
    summary: string;
    highlights: string[];
    channel: 'production';
    notes: string;
  };
  kb: {
    revision: number;
    hash: string;
    corpusVersion: string;
    enabledSections: number;
    customSections: number;
    offTopicTokenCap: number;
    updatedAt: string;
  };
  branding: {
    revision: number;
    hash: string;
    appName: string;
    organizationName: string;
    primaryColor: string;
    defaultTheme: ThemeMode;
    hasCustomLogo: boolean;
    updatedAt: string;
  };
  vault: {
    vaultVersion: string;
    fastPackBytes: number;
    shardBytes: number;
    shardCount: number;
    shards: Array<{
      shardId: number;
      categoryId: string;
      title: string;
      shortLabel: string;
      coverageSummary: string;
      revision: number;
      sha256Prefix: string;
      byteLength: number;
    }>;
  };
  model: {
    modelId: string;
    dtype: string;
    revision: string;
    approxBytes: number;
  };
  changelog: PwaChangelogEntry[];
}

export interface AdminConsoleState {
  auth: AdminSessionInfo;
  aiProvider?: AiProviderStatus;
  config: AdminGovernanceConfig;
  branding: BrandingConfig;
  categories: TopicCategory[];
  sections: PolicySection[];
  kbRevision?: number;
  kbHash?: string;
  brandingRevision?: number;
  brandingHash?: string;
  shardRevisions?: Record<number, number>;
  changelog?: PwaChangelogEntry[];
  stats: {
    totalSections: number;
    enabledSections: number;
    supersededSections?: number;
    customSections: number;
    fastPackBytes: number;
    totalVaultShardBytes: number;
    shardCount: number;
  };
}

export interface AdminBackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  config: AdminGovernanceConfig;
  branding: BrandingConfig;
  categories: TopicCategory[];
  sections: PolicySection[];
  shardRevisions?: Record<number, number>;
}

// Worker RPC Messages
export type WorkerRequest =
  | {
      type: 'INIT_ENGINE';
      checkCachedModel: boolean;
      customSections?: PolicySection[];
      categories?: TopicCategory[];
      branding?: Pick<BrandingConfig, 'appName' | 'organizationName'>;
      guardrailMode?: GuardrailMode;
      allowedDomainTags?: string[];
      forceBackend?: 'wasm';
    }
  | { type: 'ACTIVATE_NEURAL_MODEL'; forceBackend?: 'wasm' }
  | { type: 'PAUSE_MODEL_DOWNLOAD' }
  | {
      type: 'UPDATE_CORPUS';
      sections: PolicySection[];
      categories?: TopicCategory[];
      branding?: Pick<BrandingConfig, 'appName' | 'organizationName'>;
      guardrailMode?: GuardrailMode;
      allowedDomainTags?: string[];
      offTopicTokenCap?: number;
      customPersonaNote?: string;
    }
  | {
      type: 'ASK_ASSISTANT';
      requestId: string;
      query: string;
      chatHistory: ChatTurnHistoryItem[];
      settings: AssistantSettings;
      categoryFilter: TopicCategoryId;
      offlineMode: boolean;
      opfsShardsMounted: number;
      opfsFastPackMounted: boolean;
      failoverFromCloud?: boolean;
    };

export type WorkerResponse =
  | {
      type: 'ENGINE_STATE';
      state: Partial<AiModelState>;
    }
  | {
      type: 'BACKEND_RECOVERY_REQUIRED';
      requestId?: string;
      reason: string;
      fallbackBackend: 'wasm';
    }
  | {
      type: 'ASSISTANT_TOKEN';
      requestId: string;
      delta: string;
      content: string;
    }
  | {
      type: 'ASSISTANT_ANSWER';
      requestId: string;
      answerMarkdown: string;
      citations: CitationRef[];
      followUpPrompts: string[];
      telemetry: ChatTurnTelemetry;
    }
  | {
      type: 'ASSISTANT_ERROR';
      requestId: string;
      message: string;
      errorKind?: 'setup' | 'runtime';
    };
