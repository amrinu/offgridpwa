import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAuthSnapshot } from './auth/session';
import { STARTER_POLICY_SECTIONS } from './data/knowledgePack';
import { useWindowControlsOverlay } from './hooks/useWindowControlsOverlay';
import {
  applyBrandAndThemeToDocument,
  loadSavedThemePreference,
  saveCachedBranding,
  saveThemePreference,
} from './lib/brandTheme';
import { useInstallApp } from './lib/installApp';
import {
  formatWorkerErrorForUser,
  loadLocalWebGpuQuarantine,
  saveLocalWebGpuQuarantine,
} from './lib/webgpuRecovery';
import type { PolicyDraftInput } from './lib/documentParser';
import {
  loadAssistantSettings,
  loadSimulatedOffGrid,
  saveAssistantSettings,
  saveSimulatedOffGrid,
} from './storage/chatStore';
import {
  detectDevicePlatform,
  enqueueTelemetryEvent,
  flushTelemetryOnPageHide,
  flushTelemetryOutbox,
  hydrateTelemetryOutboxFromOpfs,
  isInstalledPwaDisplay,
  loadTelemetryOutbox,
  notifyTelemetryLiveUpdate,
  upsertTelemetryFeedbackInOutbox,
} from './storage/telemetryStore';
import {
  createEmptyThread,
  deriveThreadTitle,
  loadThreadsState,
  saveThreadsState,
} from './storage/threadStore';
import { streamHybridCloudChat } from './storage/hybridClient';
import {
  buildFallbackAdminState,
  createAdminKbSection,
  deleteAdminKbSection,
  exportAdminBackup,
  fetchAdminState,
  importAdminBackup,
  resetAdminBranding,
  resetAdminKb,
  updateAdminBranding,
  updateAdminCategories,
  updateAdminGovernance,
  updateAdminKbSection,
} from './storage/adminClient';
import {
  DEFAULT_FAST_PACK_BYTES,
  DEFAULT_SHARD_BYTES,
  DEFAULT_SHARD_COUNT,
  DEFAULT_TOTAL_VAULT_BYTES,
  getStorageEstimate,
  inspectVaultState,
  isOpfsSupported,
  loadLocalShardRevisions,
  purgeOpfsVault,
  readOpfsSample,
  requestPersistentStorage,
  saveLocalShardRevision,
  syncFastIndexPack,
  syncFullVaultCorpus,
  syncSingleTopicShard,
} from './storage/opfsVault';
import {
  applySystemUpdateAndReload,
  applyWaitingServiceWorkerUpdate,
  bumpRemoteShardRevision,
  checkServiceWorkerUpdate,
  computeStaleShards,
  connectServerUpdateStream,
  consumeLaunchIntentFromUrl,
  fetchFivePlaneManifest,
  loadAckReleaseState,
  loadAppliedBrandingMeta,
  loadAppliedKbMeta,
  publishSystemReleaseUpdate,
  saveAckReleaseState,
  saveAppliedBrandingMeta,
  saveAppliedKbMeta,
  subscribePwaUpdateSignals,
  subscribeSwWaitingState,
  syncAppBadge,
} from './storage/pwaUpdater';
import type {
  AdminConsoleState,
  AdminGovernanceConfig,
  AiModelState,
  AssistantSettings,
  BrandingConfig,
  ChatMessage,
  ChatThread,
  ChatTurnHistoryItem,
  OpfsShardSample,
  OpfsVaultState,
  PolicySection,
  PwaUpdateManifest,
  ReleaseBumpType,
  TelemetryEvent,
  TelemetryFeedbackRating,
  ThemeMode,
  TopicCategory,
  TopicCategoryId,
  WorkerRequest,
  WorkerResponse,
} from './types';
import { AdminConsole } from './components/AdminConsole';
import { ChatSidebar } from './components/ChatSidebar';
import { ChatWorkspace } from './components/ChatWorkspace';
import { HeaderBar } from './components/HeaderBar';
import { IconClose } from './components/Icons';
import { InstallGuideModal } from './components/InstallGuideModal';
import { OfflineOnboardingModal } from './components/OfflineOnboardingModal';
import { PolicyReaderModal } from './components/PolicyReaderModal';
import { PwaInstallGateModal } from './components/PwaInstallGateModal';
import { PwaUpdatePopup, type PwaPopupNotice } from './components/PwaUpdatePopup';
import { SettingsModal } from './components/SettingsModal';
import { UpdateCenterModal } from './components/UpdateCenterModal';

const ONBOARDING_SESSION_KEY = 'offgridpwa_onboarding_done_v1';

function isOnboardingDoneInSession(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(ONBOARDING_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function markOnboardingDoneInSession(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(ONBOARDING_SESSION_KEY, '1');
    }
  } catch {
    // Ignore storage errors
  }
}

function detectRouteFromWindow(): 'chat' | 'admin' {
  if (typeof window === 'undefined') return 'chat';
  const p = window.location.pathname.toLowerCase();
  return p === '/admin' || p.startsWith('/admin/') ? 'admin' : 'chat';
}

export const App: React.FC = () => {
  // Activate native Window Controls Overlay & Install state listeners
  useWindowControlsOverlay();
  const installApp = useInstallApp();

  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simulatedOffGrid, setSimulatedOffGrid] = useState<boolean>(() =>
    loadSimulatedOffGrid()
  );

  // Multi-Thread Chat History State
  const initialThreads = useMemo(() => loadThreadsState(), []);
  const [threads, setThreads] = useState<ChatThread[]>(initialThreads.threads);
  const [activeThreadId, setActiveThreadId] = useState<string>(initialThreads.activeThreadId);
  const activeThreadIdRef = useRef<string>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  const [settings, setSettings] = useState<AssistantSettings>(() => loadAssistantSettings());
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState<boolean>(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);

  const [isThinking, setIsThinking] = useState(false);
  const [activeTurnRoute, setActiveTurnRoute] = useState<'cloud' | 'local'>('cloud');
  const [currentRoute, setCurrentRoute] = useState<'chat' | 'admin'>(() =>
    detectRouteFromWindow()
  );
  const [adminState, setAdminState] = useState<AdminConsoleState>(() =>
    buildFallbackAdminState()
  );

  // Theme preference (user override > admin branding defaultTheme)
  const [userThemePref, setUserThemePref] = useState<ThemeMode | null>(() =>
    loadSavedThemePreference()
  );
  const effectiveThemePreference: ThemeMode =
    userThemePref ?? adminState.branding.defaultTheme ?? 'light';

  const [updateManifest, setUpdateManifest] = useState<PwaUpdateManifest | null>(null);
  const updateManifestRef = useRef<PwaUpdateManifest | null>(updateManifest);
  updateManifestRef.current = updateManifest;
  const [appliedKbRev, setAppliedKbRev] = useState<number>(() => loadAppliedKbMeta().revision);
  const [appliedBrandingRev, setAppliedBrandingRev] = useState<number>(
    () => loadAppliedBrandingMeta().revision
  );
  const [localShardRevs, setLocalShardRevs] = useState<Record<number, number>>(() =>
    loadLocalShardRevisions()
  );
  const [swUpdateWaiting, setSwUpdateWaiting] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [pwaUpdateToast, setPwaUpdateToast] = useState<string | null>(null);
  const [popupNotice, setPopupNotice] = useState<PwaPopupNotice | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'chat' | 'vault'>('chat');
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [dismissedBannerText, setDismissedBannerText] = useState<string>('');

  const [activePolicy, setActivePolicy] = useState<PolicySection | null>(null);
  const [opfsSample, setOpfsSample] = useState<OpfsShardSample | null>(null);
  const [pendingTelemetryCount, setPendingTelemetryCount] = useState<number>(
    () => loadTelemetryOutbox().length
  );
  const [isPreparingOffline, setIsPreparingOffline] = useState<boolean>(false);
  const [offlinePrepStatus, setOfflinePrepStatus] = useState<string | null>(null);
  const [onboardingStage, setOnboardingStage] = useState<
    'idle' | 'offline-setup' | 'install-pwa' | 'done'
  >(() => (isOnboardingDoneInSession() ? 'done' : 'idle'));
  const [workerAuditDone, setWorkerAuditDone] = useState<boolean>(false);
  const [vaultAuditDone, setVaultAuditDone] = useState<boolean>(false);
  const [manifestAuditDone, setManifestAuditDone] = useState<boolean>(false);
  const [adminAuditDone, setAdminAuditDone] = useState<boolean>(false);
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const prepareAbortedRef = useRef<boolean>(false);
  const launchWasShareTargetRef = useRef<boolean>(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wakeLockSentinelRef = useRef<any>(null);

  const [aiState, setAiState] = useState<AiModelState>({
    tier: 'not-downloaded',
    status: 'not-downloaded',
    computeBackend: null,
    progressPct: 0,
    downloadedBytes: 0,
    totalBytes: 960_000_000,
    statusText: 'Checking saved offline files...',
    embeddingDim: null,
    indexedChunks: STARTER_POLICY_SECTIONS.length,
    cachedInBrowser: false,
    error: null,
  });

  const [vaultState, setVaultState] = useState<OpfsVaultState>({
    supported: isOpfsSupported(),
    persisted: false,
    fastPackSynced: false,
    fastPackBytes: 0,
    fastPackSyncedAt: null,
    syncedShards: [],
    totalSyncedShardBytes: 0,
    quotaUsageBytes: 0,
    quotaTotalBytes: 0,
    syncingMode: 'idle',
    currentShardIndex: null,
    progressBytes: 0,
    targetBytes: 0,
    throughputMBps: 0,
    error: null,
  });

  const workerRef = useRef<Worker | null>(null);
  const adminStateRef = useRef<AdminConsoleState>(adminState);
  adminStateRef.current = adminState;
  const vaultSyncingModeRef = useRef<OpfsVaultState['syncingMode']>(vaultState.syncingMode);
  vaultSyncingModeRef.current = vaultState.syncingMode;
  const forceWasmRef = useRef<boolean>(loadLocalWebGpuQuarantine());
  const pendingWorkerAskRef = useRef<Map<string, WorkerRequest>>(new Map());
  const recoveredRequestIdsRef = useRef<Set<string>>(new Set());
  const hasRecoveredInitRef = useRef<boolean>(false);
  const syncAbortRef = useRef<AbortController | null>(null);
  const requestThreadMapRef = useRef<Map<string, string>>(new Map());
  const requestMetaMapRef = useRef<
    Map<
      string,
      {
        query: string;
        category: TopicCategoryId;
        originOffline: boolean;
        threadId: string;
        turnIndex: number;
        routingMode: AssistantSettings['routingMode'];
        groundingMode: AssistantSettings['groundingMode'];
        responseLengthMode: AssistantSettings['responseLength'];
      }
    >
  >(new Map());
  const activeRequestRef = useRef<{
    requestId: string;
    threadId: string;
    abortCtrl: AbortController | null;
  } | null>(null);
  const cancelledRequestIdsRef = useRef<Set<string>>(new Set());
  const hasPaintedThemeRef = useRef(false);

  const effectiveOffline = !browserOnline || simulatedOffGrid;
  const effectiveOfflineRef = useRef<boolean>(effectiveOffline);
  effectiveOfflineRef.current = effectiveOffline;

  // Telemetry runs 100% silently in the background — never surfaces toasts or badges to end users
  const flushPendingTelemetry = useCallback(async () => {
    const res = await flushTelemetryOutbox(effectiveOfflineRef.current);
    setPendingTelemetryCount(res.remainingCount);
  }, []);

  // Hydrate OPFS telemetry outbox on boot and silently flush immediately if online
  useEffect(() => {
    void hydrateTelemetryOutboxFromOpfs().then((items) => {
      setPendingTelemetryCount(items.length);
      if (items.length > 0 && !effectiveOfflineRef.current) {
        void flushPendingTelemetry();
      }
    });
  }, [flushPendingTelemetry]);

  // Silent background retry while online whenever any buffered telemetry event remains unsynced
  useEffect(() => {
    if (effectiveOffline || pendingTelemetryCount === 0) return;
    const retryTimer = window.setInterval(() => {
      if (!effectiveOfflineRef.current && loadTelemetryOutbox().length > 0) {
        void flushPendingTelemetry();
      }
    }, 20_000);
    return () => window.clearInterval(retryTimer);
  }, [effectiveOffline, pendingTelemetryCount, flushPendingTelemetry]);

  const activeThread = useMemo(() => {
    return threads.find((t) => t.id === activeThreadId) ?? threads[0];
  }, [threads, activeThreadId]);

  const messages = activeThread?.messages ?? [];
  const categoryFilter: TopicCategoryId = activeThread?.categoryFilter ?? 'all';
  const activeShardCount =
    updateManifest?.vault.shardCount || adminState.stats.shardCount || DEFAULT_SHARD_COUNT;
  const cloudAiAvailable = adminState.aiProvider?.cloudAvailable ?? true;

  // Apply Branding & Light/Dark Theme live onto <html>, <meta name="theme-color">, title & favicon
  useEffect(() => {
    applyBrandAndThemeToDocument(
      adminState.branding,
      effectiveThemePreference,
      hasPaintedThemeRef.current
    );
    saveCachedBranding(adminState.branding);
    hasPaintedThemeRef.current = true;
  }, [adminState.branding, effectiveThemePreference]);

  // React to OS dark-mode changes when themePreference === 'system'
  useEffect(() => {
    if (effectiveThemePreference !== 'system' || typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      applyBrandAndThemeToDocument(adminState.branding, 'system', true);
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [adminState.branding, effectiveThemePreference]);

  const handleChangeTheme = useCallback((mode: ThemeMode) => {
    setUserThemePref(mode);
    saveThemePreference(mode);
  }, []);

  const refreshVaultMetrics = useCallback(async () => {
    try {
      const shardCount =
        adminStateRef.current?.stats?.shardCount || DEFAULT_SHARD_COUNT;
      const [persisted, summary, estimate] = await Promise.all([
        requestPersistentStorage(),
        inspectVaultState(shardCount),
        getStorageEstimate(),
      ]);
      setVaultState((prev) => ({
        ...prev,
        supported: isOpfsSupported(),
        persisted,
        fastPackSynced: summary.fastPackPresent,
        fastPackBytes: summary.fastPackBytes,
        syncedShards: summary.syncedShards,
        totalSyncedShardBytes: summary.totalSyncedShardBytes,
        quotaUsageBytes: estimate.usage,
        quotaTotalBytes: estimate.quota,
      }));
    } finally {
      setVaultAuditDone(true);
    }
  }, []);

  // Persist multi-thread conversations
  useEffect(() => {
    saveThreadsState(threads, activeThreadId);
  }, [threads, activeThreadId]);

  useEffect(() => {
    saveAssistantSettings(settings);
  }, [settings]);

  const updateThreadMessages = useCallback(
    (threadId: string, updater: (prevMsgs: ChatMessage[]) => ChatMessage[]) => {
      setThreads((prevThreads) =>
        prevThreads.map((t) => {
          if (t.id !== threadId) return t;
          const nextMsgs = updater(t.messages);
          return {
            ...t,
            title: deriveThreadTitle(nextMsgs),
            updatedAt: Date.now(),
            messages: nextMsgs,
          };
        })
      );
    },
    []
  );

  const handleCreateNewThread = useCallback(() => {
    const fresh = createEmptyThread('all');
    setThreads((prev) => [fresh, ...prev]);
    setActiveThreadId(fresh.id);
    window.setTimeout(() => {
      document.getElementById('chat-query-input')?.focus();
    }, 30);
  }, []);

  const abortActiveRequestIfMatching = useCallback((threadId?: string) => {
    const active = activeRequestRef.current;
    if (!active) return;
    if (threadId && active.threadId !== threadId) return;
    cancelledRequestIdsRef.current.add(active.requestId);
    active.abortCtrl?.abort(new DOMException('Cancelled', 'AbortError'));
    requestThreadMapRef.current.delete(active.requestId);
    requestMetaMapRef.current.delete(active.requestId);
    pendingWorkerAskRef.current.delete(active.requestId);
    activeRequestRef.current = null;
    setIsThinking(false);
  }, []);

  const handleDeleteThread = useCallback(
    (id: string) => {
      abortActiveRequestIfMatching(id);
      setThreads((prev) => {
        const remaining = prev.filter((t) => t.id !== id);
        if (remaining.length === 0) {
          const fresh = createEmptyThread('all');
          setActiveThreadId(fresh.id);
          return [fresh];
        }
        if (activeThreadIdRef.current === id) {
          setActiveThreadId(remaining[0].id);
        }
        return remaining;
      });
    },
    [abortActiveRequestIfMatching]
  );

  const handleSelectCategoryFilter = useCallback((cat: TopicCategoryId) => {
    const tid = activeThreadIdRef.current;
    setThreads((prev) =>
      prev.map((t) => (t.id === tid ? { ...t, categoryFilter: cat } : t))
    );
  }, []);

  const handleResetCurrentChat = useCallback(() => {
    const tid = activeThreadIdRef.current;
    abortActiveRequestIfMatching(tid);
    setThreads((prev) =>
      prev.map((t) =>
        t.id === tid
          ? { ...t, title: 'New inquiry', updatedAt: Date.now(), messages: [] }
          : t
      )
    );
  }, [abortActiveRequestIfMatching]);

  // Online/offline listeners & keyboard shortcuts (Escape, Cmd/Ctrl+K)
  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePolicy(null);
        setOpfsSample(null);
        setSettingsOpen(false);
        setInstallGuideOpen(false);
        setUpdateModalOpen(false);
        setPopupOpen(false);
        setMobileSidebarOpen(false);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (currentRouteRef.current === 'chat') {
          e.preventDefault();
          handleCreateNewThread();
        }
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('keydown', onKeyDown);

    void refreshVaultMetrics();

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshVaultMetrics, handleCreateNewThread]);

  // Initialize Dedicated Local Gemma 3 Web Worker & Fetch Live Admin State
  const initialAck = loadAckReleaseState();
  const ackInitRef = useRef<boolean>(initialAck.initialized);
  const ackSysKeyRef = useRef<string>(initialAck.systemKey);
  const ackKbRevRef = useRef<number>(initialAck.kbRevision);
  const ackBrandRevRef = useRef<number>(initialAck.brandingRevision);
  const currentRouteRef = useRef<'chat' | 'admin'>(currentRoute);
  currentRouteRef.current = currentRoute;

  const appliedKbRevRef = useRef<number>(appliedKbRev);
  const appliedKbHashRef = useRef<string>(loadAppliedKbMeta().hash);
  const appliedBrandRevRef = useRef<number>(appliedBrandingRev);
  const appliedBrandHashRef = useRef<string>(loadAppliedBrandingMeta().hash);
  const prevOfflineRef = useRef<boolean>(effectiveOffline);

  useEffect(() => {
    let disposed = false;

    const spawnAiWorker = (opts: {
      forceWasm: boolean;
      autoActivate?: boolean;
      replayRequest?: WorkerRequest;
    }) => {
      if (disposed) return;

      const prevWorker = workerRef.current;
      if (prevWorker) {
        prevWorker.onmessage = null;
        prevWorker.onerror = null;
        prevWorker.terminate();
      }

      const worker = new Worker(new URL('./worker/ai.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;

      worker.onerror = (errEvent) => {
        if (disposed || workerRef.current !== worker) return;
        const active = activeRequestRef.current;
        if (active && active.abortCtrl === null) {
          const reqId = active.requestId;
          const targetTid = requestThreadMapRef.current.get(reqId) ?? active.threadId;
          activeRequestRef.current = null;
          requestThreadMapRef.current.delete(reqId);
          requestMetaMapRef.current.delete(reqId);
          pendingWorkerAskRef.current.delete(reqId);
          setIsThinking(false);
          const formatted = formatWorkerErrorForUser(
            errEvent?.message || 'Unexpected worker crash',
            'runtime'
          );
          updateThreadMessages(targetTid, (prev) => {
            const turn: ChatMessage = {
              id: reqId,
              role: 'assistant',
              content: `### ${formatted.heading}\n\n${formatted.body}`,
              createdAt: Date.now(),
              isStreaming: false,
            };
            const idx = prev.findIndex((m) => m.id === reqId);
            if (idx === -1) return [...prev, turn];
            const copy = [...prev];
            copy[idx] = turn;
            return copy;
          });
        }
      };

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (disposed || workerRef.current !== worker) return;
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'ENGINE_STATE') {
          setAiState((prev) => ({ ...prev, ...msg.state }));
          if (msg.state.cachedInBrowser !== undefined) {
            setWorkerAuditDone(true);
          }
          return;
        }

        if (msg.type === 'BACKEND_RECOVERY_REQUIRED') {
          forceWasmRef.current = true;
          saveLocalWebGpuQuarantine(msg.reason);

          const reqId = msg.requestId;
          if (reqId) {
            if (cancelledRequestIdsRef.current.has(reqId)) {
              cancelledRequestIdsRef.current.delete(reqId);
              pendingWorkerAskRef.current.delete(reqId);
              requestThreadMapRef.current.delete(reqId);
              requestMetaMapRef.current.delete(reqId);
              spawnAiWorker({ forceWasm: true });
              return;
            }

            const pendingReq = pendingWorkerAskRef.current.get(reqId);
            if (pendingReq && !recoveredRequestIdsRef.current.has(reqId)) {
              recoveredRequestIdsRef.current.add(reqId);
              const targetTid =
                requestThreadMapRef.current.get(reqId) ?? activeThreadIdRef.current;
              setAiState((prev) => ({
                ...prev,
                status: 'initializing',
                computeBackend: 'wasm',
                progressPct: 95,
                statusText: 'Adjusting offline assistant for this device...',
                error: null,
              }));
              // Reset any partial streamed tokens from the failed GPU run before clean WASM replay
              updateThreadMessages(targetTid, (prev) => {
                const idx = prev.findIndex((m) => m.id === reqId);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], content: '', isStreaming: true };
                return copy;
              });
              spawnAiWorker({ forceWasm: true, replayRequest: pendingReq });
              return;
            }

            // Already retried once or no replay payload -> surface calm sanitized message
            if (activeRequestRef.current?.requestId === reqId) {
              activeRequestRef.current = null;
            }
            setIsThinking(false);
            const targetTid =
              requestThreadMapRef.current.get(reqId) ?? activeThreadIdRef.current;
            requestThreadMapRef.current.delete(reqId);
            requestMetaMapRef.current.delete(reqId);
            pendingWorkerAskRef.current.delete(reqId);
            const formatted = formatWorkerErrorForUser(msg.reason, 'runtime');
            updateThreadMessages(targetTid, (prev) => {
              const turn: ChatMessage = {
                id: reqId,
                role: 'assistant',
                content: `### ${formatted.heading}\n\n${formatted.body}`,
                createdAt: Date.now(),
                isStreaming: false,
              };
              const idx = prev.findIndex((m) => m.id === reqId);
              if (idx === -1) return [...prev, turn];
              const copy = [...prev];
              copy[idx] = turn;
              return copy;
            });
            spawnAiWorker({ forceWasm: true });
            return;
          }

          // Recovery triggered during initial model activation (no chat query in flight)
          if (!hasRecoveredInitRef.current) {
            hasRecoveredInitRef.current = true;
            setAiState((prev) => ({
              ...prev,
              status: 'initializing',
              computeBackend: 'wasm',
              progressPct: 95,
              statusText: 'Starting offline assistant in standard mode...',
              error: null,
            }));
            spawnAiWorker({ forceWasm: true, autoActivate: true });
          } else {
            const formatted = formatWorkerErrorForUser(msg.reason, 'runtime');
            setAiState((prev) => ({
              ...prev,
              status: 'error',
              error: formatted.body,
            }));
          }
          return;
        }

        if (msg.type === 'ASSISTANT_TOKEN') {
          if (cancelledRequestIdsRef.current.has(msg.requestId)) return;
          const targetTid =
            requestThreadMapRef.current.get(msg.requestId) ?? activeThreadIdRef.current;
          updateThreadMessages(targetTid, (prev) => {
            const idx = prev.findIndex((m) => m.id === msg.requestId);
            if (idx === -1) {
              return [
                ...prev,
                {
                  id: msg.requestId,
                  role: 'assistant',
                  content: msg.content,
                  createdAt: Date.now(),
                  isStreaming: true,
                },
              ];
            }
            const copy = [...prev];
            copy[idx] = { ...copy[idx], content: msg.content, isStreaming: true };
            return copy;
          });
          return;
        }

        if (msg.type === 'ASSISTANT_ANSWER') {
          pendingWorkerAskRef.current.delete(msg.requestId);
          recoveredRequestIdsRef.current.delete(msg.requestId);
          if (cancelledRequestIdsRef.current.has(msg.requestId)) {
            cancelledRequestIdsRef.current.delete(msg.requestId);
            requestThreadMapRef.current.delete(msg.requestId);
            requestMetaMapRef.current.delete(msg.requestId);
            return;
          }
          if (activeRequestRef.current?.requestId === msg.requestId) {
            activeRequestRef.current = null;
          }
          setIsThinking(false);
          const targetTid =
            requestThreadMapRef.current.get(msg.requestId) ?? activeThreadIdRef.current;
          const reqMeta = requestMetaMapRef.current.get(msg.requestId);
          requestThreadMapRef.current.delete(msg.requestId);
          requestMetaMapRef.current.delete(msg.requestId);
          const completedTurn: ChatMessage = {
            id: msg.requestId,
            role: 'assistant',
            content: msg.answerMarkdown,
            createdAt: Date.now(),
            isStreaming: false,
            citations: msg.citations,
            followUpPrompts: msg.followUpPrompts,
            telemetry: msg.telemetry,
          };
          updateThreadMessages(targetTid, (prev) => {
            const idx = prev.findIndex((m) => m.id === msg.requestId);
            if (idx === -1) return [...prev, completedTurn];
            const copy = [...prev];
            copy[idx] = completedTurn;
            return copy;
          });

          if (reqMeta) {
            const authUser = getAuthSnapshot().session?.user;
            const resolvedIntent = msg.telemetry.intentTier ?? 'in-scope';
            const telEvent: TelemetryEvent = {
              eventId: msg.requestId,
              threadId: reqMeta.threadId,
              turnIndex: reqMeta.turnIndex,
              timestamp: new Date().toISOString(),
              query: reqMeta.query,
              responseText: msg.answerMarkdown,
              responseStatus: resolvedIntent === 'out-of-scope' ? 'refused' : 'ok',
              category: msg.citations[0]?.category ?? reqMeta.category,
              categoryFilter: reqMeta.category,
              intentTier: resolvedIntent,
              executionMode: msg.telemetry.failoverFromCloud ? 'auto-failover' : 'local-offline',
              engineTier: msg.telemetry.engineTier,
              modelLabel: msg.telemetry.modelLabel,
              computeBackend: msg.telemetry.computeBackend,
              routingMode: reqMeta.routingMode,
              groundingMode: reqMeta.groundingMode,
              responseLengthMode: reqMeta.responseLengthMode,
              detectedLanguage: msg.telemetry.detectedLanguage,
              latencyMs: msg.telemetry.latencyMs,
              tokensGenerated: msg.telemetry.tokensGenerated,
              tokensPerSec: msg.telemetry.tokensPerSec,
              networkBytesUsed: msg.telemetry.networkBytesUsed,
              topScore: msg.telemetry.topScore,
              citedDocuments: msg.citations.map((c) => c.documentCode),
              citations: msg.citations.map((c) => ({
                sectionId: c.sectionId,
                documentCode: c.documentCode,
                sectionCode: c.sectionCode,
                sectionTitle: c.sectionTitle,
                category: c.category,
                score: c.score,
              })),
              followUpPrompts: msg.followUpPrompts,
              originOffline: reqMeta.originOffline || effectiveOfflineRef.current,
              failoverFromCloud: Boolean(msg.telemetry.failoverFromCloud),
              offlinePacksMounted: msg.telemetry.opfsShardsMounted,
              kbRevision: adminStateRef.current?.kbRevision,
              appVersion: updateManifestRef.current?.shell.appVersion,
              devicePlatform: detectDevicePlatform(),
              isInstalledPwa: isInstalledPwaDisplay(),
              ...(authUser ? { userEmail: authUser.email, userName: authUser.name } : {}),
            };
            void enqueueTelemetryEvent(telEvent).then((items) => {
              setPendingTelemetryCount(items.length);
              if (!effectiveOfflineRef.current) {
                void flushPendingTelemetry();
              }
            });
          }
          return;
        }

        if (msg.type === 'ASSISTANT_ERROR') {
          pendingWorkerAskRef.current.delete(msg.requestId);
          recoveredRequestIdsRef.current.delete(msg.requestId);
          if (cancelledRequestIdsRef.current.has(msg.requestId)) {
            cancelledRequestIdsRef.current.delete(msg.requestId);
            requestThreadMapRef.current.delete(msg.requestId);
            requestMetaMapRef.current.delete(msg.requestId);
            return;
          }
          if (activeRequestRef.current?.requestId === msg.requestId) {
            activeRequestRef.current = null;
          }
          setIsThinking(false);
          const targetTid =
            requestThreadMapRef.current.get(msg.requestId) ?? activeThreadIdRef.current;
          const reqMeta = requestMetaMapRef.current.get(msg.requestId);
          requestThreadMapRef.current.delete(msg.requestId);
          requestMetaMapRef.current.delete(msg.requestId);
          const formatted = formatWorkerErrorForUser(msg.message, msg.errorKind ?? 'setup');
          const errTurn: ChatMessage = {
            id: msg.requestId,
            role: 'assistant',
            content: `### ${formatted.heading}\n\n${formatted.body}`,
            createdAt: Date.now(),
            isStreaming: false,
          };
          updateThreadMessages(targetTid, (prev) => {
            const idx = prev.findIndex((m) => m.id === msg.requestId);
            if (idx === -1) return [...prev, errTurn];
            const copy = [...prev];
            copy[idx] = errTurn;
            return copy;
          });
          if (reqMeta) {
            const authUser = getAuthSnapshot().session?.user;
            const errTelEvent: TelemetryEvent = {
              eventId: msg.requestId,
              threadId: reqMeta.threadId,
              turnIndex: reqMeta.turnIndex,
              timestamp: new Date().toISOString(),
              query: reqMeta.query,
              responseText: errTurn.content,
              responseStatus: 'error',
              errorMessage: msg.message.slice(0, 800),
              category: reqMeta.category,
              categoryFilter: reqMeta.category,
              intentTier: 'in-scope',
              executionMode: 'local-offline',
              modelLabel: formatted.heading,
              routingMode: reqMeta.routingMode,
              groundingMode: reqMeta.groundingMode,
              responseLengthMode: reqMeta.responseLengthMode,
              detectedLanguage: 'English',
              latencyMs: 0,
              citedDocuments: [],
              originOffline: reqMeta.originOffline || effectiveOfflineRef.current,
              kbRevision: adminStateRef.current?.kbRevision,
              appVersion: updateManifestRef.current?.shell.appVersion,
              devicePlatform: detectDevicePlatform(),
              isInstalledPwa: isInstalledPwaDisplay(),
              ...(authUser ? { userEmail: authUser.email, userName: authUser.name } : {}),
            };
            void enqueueTelemetryEvent(errTelEvent).then((items) => {
              setPendingTelemetryCount(items.length);
              if (!effectiveOfflineRef.current) {
                void flushPendingTelemetry();
              }
            });
          }
        }
      };

      const snapshotAdmin = adminStateRef.current ?? buildFallbackAdminState();
      const initReq: WorkerRequest = {
        type: 'INIT_ENGINE',
        checkCachedModel: true,
        customSections: snapshotAdmin.sections,
        categories: snapshotAdmin.categories,
        branding: {
          appName: snapshotAdmin.branding.appName,
          organizationName: snapshotAdmin.branding.organizationName,
        },
        guardrailMode: snapshotAdmin.config.guardrailMode,
        allowedDomainTags: snapshotAdmin.config.allowedDomainTags,
        ...(opts.forceWasm ? { forceBackend: 'wasm' } : {}),
      };
      worker.postMessage(initReq);

      worker.postMessage({
        type: 'UPDATE_CORPUS',
        sections: snapshotAdmin.sections,
        categories: snapshotAdmin.categories,
        branding: {
          appName: snapshotAdmin.branding.appName,
          organizationName: snapshotAdmin.branding.organizationName,
        },
        guardrailMode: snapshotAdmin.config.guardrailMode,
        allowedDomainTags: snapshotAdmin.config.allowedDomainTags,
        offTopicTokenCap: snapshotAdmin.config.offTopicTokenCap,
        customPersonaNote: snapshotAdmin.config.customPersonaNote,
      } satisfies WorkerRequest);

      if (opts.autoActivate) {
        worker.postMessage({
          type: 'ACTIVATE_NEURAL_MODEL',
          ...(opts.forceWasm ? { forceBackend: 'wasm' } : {}),
        } satisfies WorkerRequest);
      }

      if (opts.replayRequest) {
        worker.postMessage(opts.replayRequest);
      }
    };

    spawnAiWorker({ forceWasm: forceWasmRef.current });

    const onPopState = () => setCurrentRoute(detectRouteFromWindow());
    window.addEventListener('popstate', onPopState);

    void fetchAdminState()
      .then((fresh) => {
        if (disposed) return;
        setAdminState(fresh);
        adminStateRef.current = fresh;
        if (typeof fresh.kbRevision === 'number') {
          setAppliedKbRev(fresh.kbRevision);
          appliedKbRevRef.current = fresh.kbRevision;
          appliedKbHashRef.current = fresh.kbHash || '';
        }
        if (typeof fresh.brandingRevision === 'number') {
          setAppliedBrandingRev(fresh.brandingRevision);
          appliedBrandRevRef.current = fresh.brandingRevision;
          appliedBrandHashRef.current = fresh.brandingHash || '';
        }
        workerRef.current?.postMessage({
          type: 'UPDATE_CORPUS',
          sections: fresh.sections,
          categories: fresh.categories,
          branding: {
            appName: fresh.branding.appName,
            organizationName: fresh.branding.organizationName,
          },
          guardrailMode: fresh.config.guardrailMode,
          allowedDomainTags: fresh.config.allowedDomainTags,
          offTopicTokenCap: fresh.config.offTopicTokenCap,
          customPersonaNote: fresh.config.customPersonaNote,
        } satisfies WorkerRequest);
      })
      .finally(() => {
        setAdminAuditDone(true);
      });

    void fetchFivePlaneManifest()
      .then((mf) => {
        if (mf) {
          setUpdateManifest(mf);
          const sysKey = `${mf.shell.appVersion}::${mf.shell.buildId}`;
          const brRev = mf.branding?.revision ?? 1;
          if (!ackInitRef.current) {
            ackInitRef.current = true;
            ackSysKeyRef.current = sysKey;
            ackKbRevRef.current = mf.kb.revision;
            ackBrandRevRef.current = brRev;
            saveAckReleaseState(sysKey, mf.kb.revision, brRev);
          }
        }
      })
      .finally(() => {
        setManifestAuditDone(true);
      });

    const unsubSw = subscribeSwWaitingState((waiting) => setSwUpdateWaiting(waiting));

    return () => {
      disposed = true;
      unsubSw();
      window.removeEventListener('popstate', onPopState);
      if (workerRef.current) {
        workerRef.current.onmessage = null;
        workerRef.current.onerror = null;
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, [updateThreadMessages]);

  const syncStateToAppAndWorker = useCallback((nextState: AdminConsoleState) => {
    setAdminState(nextState);
    if (typeof nextState.kbRevision === 'number') {
      setAppliedKbRev(nextState.kbRevision);
      appliedKbRevRef.current = nextState.kbRevision;
      appliedKbHashRef.current = nextState.kbHash || '';
      saveAppliedKbMeta(nextState.kbRevision, nextState.kbHash || '');
    }
    const nextBrandRev = nextState.brandingRevision ?? nextState.branding.revision ?? 1;
    setAppliedBrandingRev(nextBrandRev);
    appliedBrandRevRef.current = nextBrandRev;
    appliedBrandHashRef.current = nextState.brandingHash || '';
    saveAppliedBrandingMeta(nextBrandRev, nextState.brandingHash || '');

    if (workerRef.current) {
      workerRef.current.postMessage({
        type: 'UPDATE_CORPUS',
        sections: nextState.sections,
        categories: nextState.categories,
        branding: {
          appName: nextState.branding.appName,
          organizationName: nextState.branding.organizationName,
        },
        guardrailMode: nextState.config.guardrailMode,
        allowedDomainTags: nextState.config.allowedDomainTags,
        offTopicTokenCap: nextState.config.offTopicTokenCap,
        customPersonaNote: nextState.config.customPersonaNote,
      } satisfies WorkerRequest);
    }
  }, []);

  const processIncomingManifest = useCallback(
    async (mf: PwaUpdateManifest, announceIfUpToDate = false) => {
      setUpdateManifest(mf);
      const sysKey = `${mf.shell.appVersion}::${mf.shell.buildId}`;
      const incomingBrandRev = mf.branding?.revision ?? 1;
      const incomingBrandHash = mf.branding?.hash ?? '';

      if (!ackInitRef.current) {
        ackInitRef.current = true;
        ackSysKeyRef.current = sysKey;
        ackKbRevRef.current = mf.kb.revision;
        ackBrandRevRef.current = incomingBrandRev;
        saveAckReleaseState(sysKey, mf.kb.revision, incomingBrandRev);
        return;
      }

      const latestPlane = mf.changelog[0]?.plane;
      const hasSystemUpdate =
        Boolean(ackSysKeyRef.current) && sysKey !== ackSysKeyRef.current;
      const kbHashChanged =
        Boolean(appliedKbHashRef.current) && mf.kb.hash !== appliedKbHashRef.current;
      const isKbOrConfigPlane =
        latestPlane === 'kb' || latestPlane === 'config';
      const hasNewKb =
        kbHashChanged ||
        (mf.kb.revision > appliedKbRevRef.current &&
          !hasSystemUpdate &&
          latestPlane !== 'vault' &&
          latestPlane !== 'branding');
      const hasNewBranding =
        incomingBrandRev > appliedBrandRevRef.current ||
        (Boolean(appliedBrandHashRef.current) &&
          Boolean(incomingBrandHash) &&
          incomingBrandHash !== appliedBrandHashRef.current);

      if (hasNewKb || hasNewBranding) {
        const fresh = await fetchAdminState();
        syncStateToAppAndWorker(fresh);
        if (hasNewBranding) {
          setPwaUpdateToast(`Updated app appearance (${fresh.branding.appName}) ✓`);
        } else if (isKbOrConfigPlane || kbHashChanged) {
          const latestTitle = mf.changelog[0]?.title || `Policy Update #${mf.kb.revision}`;
          setPwaUpdateToast(`Updated policies: ${latestTitle}`);
        }
      } else if (announceIfUpToDate && !hasSystemUpdate) {
        setPwaUpdateToast('Everything is up to date');
      }

      if (hasSystemUpdate && currentRouteRef.current === 'chat') {
        void checkServiceWorkerUpdate();
        setPopupNotice({
          kind: 'system',
          badge: `APP UPDATE · v${mf.shell.appVersion}`,
          title: mf.shell.title,
          summary: mf.shell.summary,
          highlights: mf.shell.highlights,
          systemKey: sysKey,
          kbRevision: mf.kb.revision,
          brandingRevision: incomingBrandRev,
        });
        setPopupOpen(true);
        return;
      }

      if (
        (mf.kb.revision > ackKbRevRef.current || incomingBrandRev > ackBrandRevRef.current) &&
        currentRouteRef.current === 'chat'
      ) {
        const latest = mf.changelog[0];
        const kind: PwaPopupNotice['kind'] =
          latest?.plane === 'vault'
            ? 'vault'
            : latest?.plane === 'branding' || hasNewBranding
              ? 'branding'
              : 'kb';

        // Branding changes apply live seamlessly (with toast) without forcing a blocking modal;
        // Policy / Offline Pack updates pop the clear notification card
        if (kind === 'branding') {
          ackKbRevRef.current = mf.kb.revision;
          ackBrandRevRef.current = incomingBrandRev;
          saveAckReleaseState(sysKey, mf.kb.revision, incomingBrandRev);
          return;
        }

        setPopupNotice({
          kind,
          badge:
            kind === 'vault'
              ? `OFFLINE PACK UPDATE · #${mf.kb.revision}`
              : `POLICY UPDATE · #${mf.kb.revision}`,
          title: latest?.title || `Policies Updated (#${mf.kb.revision})`,
          summary:
            latest?.summary ||
            'The latest policy guides and rules have been updated on your device.',
          highlights: latest?.highlights || [
            latest?.summary || 'Updated active policy guides',
            'Applies immediately with no reload needed',
          ],
          systemKey: sysKey,
          kbRevision: mf.kb.revision,
          brandingRevision: incomingBrandRev,
        });
        setPopupOpen(true);
      }
    },
    [syncStateToAppAndWorker]
  );

  const checkAndHotSyncUpdates = useCallback(
    async (announceIfUpToDate = false) => {
      if (effectiveOffline) return;
      setIsCheckingUpdates(true);
      try {
        await checkServiceWorkerUpdate();
        const mf = await fetchFivePlaneManifest();
        if (!mf) return;
        await processIncomingManifest(mf, announceIfUpToDate);
      } finally {
        setIsCheckingUpdates(false);
      }
    },
    [effectiveOffline, processIncomingManifest]
  );

  // Real-Time Server-to-Client SSE Push Connection (/api/updates/stream) when Online
  useEffect(() => {
    if (effectiveOffline) return;
    let disconnect: (() => void) | null = null;
    const connectTimer = setTimeout(() => {
      disconnect = connectServerUpdateStream(
        (mf) => {
          void processIncomingManifest(mf, false);
        },
        () => {
          notifyTelemetryLiveUpdate({ broadcastCrossTab: false });
        }
      );
    }, 800);
    return () => {
      clearTimeout(connectTimer);
      if (disconnect) disconnect();
    };
  }, [effectiveOffline, processIncomingManifest]);

  // Automatic Reconnect Catch-Up & BroadcastChannel / Tab Focus Sync + Silent Telemetry Auto-Sync
  useEffect(() => {
    if (prevOfflineRef.current && !effectiveOffline) {
      void checkAndHotSyncUpdates(false);
      void flushPendingTelemetry();
    } else if (!effectiveOffline && loadTelemetryOutbox().length > 0) {
      void flushPendingTelemetry();
    }
    prevOfflineRef.current = effectiveOffline;
  }, [effectiveOffline, checkAndHotSyncUpdates, flushPendingTelemetry]);

  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'visible' && !effectiveOffline) {
        void checkAndHotSyncUpdates(false);
        void flushPendingTelemetry();
      } else if (document.visibilityState === 'hidden') {
        flushTelemetryOnPageHide(effectiveOfflineRef.current);
      }
    };
    const onWindowFocus = () => {
      if (!effectiveOfflineRef.current && loadTelemetryOutbox().length > 0) {
        void flushPendingTelemetry();
      }
    };
    const onPageHide = () => {
      flushTelemetryOnPageHide(effectiveOfflineRef.current);
    };
    const unsubBroadcast = subscribePwaUpdateSignals((payload) => {
      if (payload.type === 'PWA_UPDATE_APPLIED') {
        setPopupOpen(false);
        setPopupNotice(null);
        return;
      }
      if (!effectiveOffline) {
        void checkAndHotSyncUpdates(false);
      }
    });
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('pagehide', onPageHide);
      unsubBroadcast();
    };
  }, [effectiveOffline, checkAndHotSyncUpdates, flushPendingTelemetry]);

  const handleNavigateRoute = useCallback((target: 'chat' | 'admin') => {
    const nextPath = target === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setCurrentRoute(target);
  }, []);

  const markAdminInitiatedAck = (mf: PwaUpdateManifest | null) => {
    if (!mf) return;
    setUpdateManifest(mf);
    const sysKey = `${mf.shell.appVersion}::${mf.shell.buildId}`;
    const brRev = mf.branding?.revision ?? 1;
    ackInitRef.current = true;
    ackSysKeyRef.current = sysKey;
    ackKbRevRef.current = mf.kb.revision;
    ackBrandRevRef.current = brRev;
    saveAckReleaseState(sysKey, mf.kb.revision, brRev);
  };

  // Admin Mutation Handlers
  const handleAdminCreateSection = async (draft: PolicyDraftInput) => {
    const next = await createAdminKbSection(draft, adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminUpdateSection = async (id: string, patch: Record<string, unknown>) => {
    const next = await updateAdminKbSection(id, patch, adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminDeleteSection = async (id: string) => {
    const next = await deleteAdminKbSection(id, adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminSaveCategories = async (categories: TopicCategory[]) => {
    const next = await updateAdminCategories(categories, adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminResetKb = async () => {
    const next = await resetAdminKb();
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminSaveGovernance = async (patch: Partial<AdminGovernanceConfig>) => {
    const next = await updateAdminGovernance(patch, adminState);
    syncStateToAppAndWorker(next);
    if (patch.defaultRoutingMode) {
      setSettings((prev) => ({ ...prev, routingMode: patch.defaultRoutingMode! }));
    }
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminSaveBranding = async (patch: Partial<BrandingConfig>) => {
    const next = await updateAdminBranding(patch, adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleAdminResetBranding = async () => {
    const next = await resetAdminBranding(adminState);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleExportAdminBackup = async () => {
    const payload = await exportAdminBackup(adminState);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `offgridpwa-admin-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportAdminBackup = async (payload: Record<string, unknown>) => {
    const next = await importAdminBackup(payload);
    syncStateToAppAndWorker(next);
    markAdminInitiatedAck(await fetchFivePlaneManifest());
  };

  const handleBumpShardRevision = async (shardId: number) => {
    const res = await bumpRemoteShardRevision(shardId);
    if (res?.state) {
      syncStateToAppAndWorker(res.state);
      markAdminInitiatedAck(await fetchFivePlaneManifest());
    }
  };

  const handlePublishSystemRelease = async (params: {
    releaseType: ReleaseBumpType;
    title: string;
    summary: string;
    highlights: string[];
  }) => {
    const res = await publishSystemReleaseUpdate(params);
    if (res) {
      syncStateToAppAndWorker(res.state);
      markAdminInitiatedAck(res.manifest);
    }
  };

  const handleUpdateSettings = (patch: Partial<AssistantSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const handleOpenSettings = (tab: 'chat' | 'vault' = 'chat') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const handleToggleSimulatedOffGrid = () => {
    if (!browserOnline) return;
    setSimulatedOffGrid((prev) => {
      const next = !prev;
      saveSimulatedOffGrid(next);
      return next;
    });
  };

  const handleInstallAppClick = async () => {
    if (installApp.canPrompt) {
      const res = await installApp.install();
      if (res === 'unavailable') {
        setInstallGuideOpen(true);
      }
    } else {
      setInstallGuideOpen(true);
    }
  };

  const handleStopGeneration = useCallback(() => {
    const active = activeRequestRef.current;
    if (!active) {
      setIsThinking(false);
      return;
    }
    cancelledRequestIdsRef.current.add(active.requestId);
    active.abortCtrl?.abort(new DOMException('Stopped by user', 'AbortError'));
    requestThreadMapRef.current.delete(active.requestId);
    requestMetaMapRef.current.delete(active.requestId);
    pendingWorkerAskRef.current.delete(active.requestId);
    activeRequestRef.current = null;
    setIsThinking(false);

    updateThreadMessages(active.threadId, (prev) =>
      prev.flatMap((m) => {
        if (m.id !== active.requestId) return [m];
        if (!m.content.trim()) return [];
        return [{ ...m, isStreaming: false }];
      })
    );
  }, [updateThreadMessages]);

  const handleSendQuery = useCallback(
    (query: string) => {
      // Cancel any previous in-flight generation cleanly before starting a new turn
      if (activeRequestRef.current) {
        handleStopGeneration();
      }
      const targetThreadId = activeThreadIdRef.current;
      const currentThread = threads.find((t) => t.id === targetThreadId) ?? threads[0];
      const currentMsgs = currentThread?.messages ?? [];
      const currentCat = currentThread?.categoryFilter ?? 'all';

      const userMsgId = `usr-${Date.now()}`;
      const reqId = `ast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const turnIndex = currentMsgs.filter((m) => m.role === 'user').length + 1;
      const devicePlatform = detectDevicePlatform();
      const installedPwa = isInstalledPwaDisplay();
      const appVersion = updateManifestRef.current?.shell.appVersion;
      requestThreadMapRef.current.set(reqId, targetThreadId);
      requestMetaMapRef.current.set(reqId, {
        query,
        category: currentCat,
        originOffline: effectiveOffline,
        threadId: targetThreadId,
        turnIndex,
        routingMode: settings.routingMode,
        groundingMode: settings.groundingMode,
        responseLengthMode: settings.responseLength,
      });

      const historyForTurn: ChatTurnHistoryItem[] = currentMsgs
        .filter((m) => !m.isStreaming && m.content.trim().length > 0)
        .slice(-6)
        .map((m) => ({
          role: m.role,
          content: m.content,
        }));

      updateThreadMessages(targetThreadId, (prev) => [
        ...prev,
        {
          id: userMsgId,
          role: 'user',
          content: query,
          createdAt: Date.now(),
        },
        {
          id: reqId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          isStreaming: true,
        },
      ]);
      setIsThinking(true);

      const dispatchToLocalWorker = (failoverFromCloud: boolean) => {
        if (cancelledRequestIdsRef.current.has(reqId)) return;
        if (!workerRef.current) {
          setIsThinking(false);
          return;
        }
        activeRequestRef.current = { requestId: reqId, threadId: targetThreadId, abortCtrl: null };
        setActiveTurnRoute('local');
        if (failoverFromCloud) {
          updateThreadMessages(targetThreadId, (prev) => {
            const idx = prev.findIndex((m) => m.id === reqId);
            if (idx === -1) return prev;
            const copy = [...prev];
            copy[idx] = { ...copy[idx], content: '', isStreaming: true };
            return copy;
          });
        }
        const req: WorkerRequest = {
          type: 'ASK_ASSISTANT',
          requestId: reqId,
          query,
          chatHistory: historyForTurn,
          settings,
          categoryFilter: currentCat,
          offlineMode: effectiveOffline,
          opfsShardsMounted: vaultState.syncedShards.length,
          opfsFastPackMounted: vaultState.fastPackSynced,
          failoverFromCloud,
        };
        pendingWorkerAskRef.current.set(reqId, req);
        workerRef.current.postMessage(req);
      };

      const useCloudHybrid =
        !effectiveOffline &&
        settings.routingMode === 'hybrid-auto' &&
        (adminStateRef.current?.aiProvider?.cloudAvailable ?? true);
      if (!useCloudHybrid) {
        dispatchToLocalWorker(false);
        return;
      }

      const turnAbort = new AbortController();
      activeRequestRef.current = {
        requestId: reqId,
        threadId: targetThreadId,
        abortCtrl: turnAbort,
      };
      setActiveTurnRoute('cloud');
      void (async () => {
        try {
          const result = await streamHybridCloudChat({
            payload: {
              requestId: reqId,
              threadId: targetThreadId,
              turnIndex,
              query,
              chatHistory: historyForTurn,
              settings,
              categoryFilter: currentCat,
              opfsShardsMounted: vaultState.syncedShards.length,
              opfsFastPackMounted: vaultState.fastPackSynced,
              ...(appVersion ? { appVersion } : {}),
              devicePlatform,
              isInstalledPwa: installedPwa,
            },
            signal: turnAbort.signal,
            onToken: (content) => {
              if (cancelledRequestIdsRef.current.has(reqId)) return;
              updateThreadMessages(targetThreadId, (prev) => {
                const idx = prev.findIndex((m) => m.id === reqId);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], content, isStreaming: true };
                return copy;
              });
            },
          });

          if (cancelledRequestIdsRef.current.has(reqId)) {
            cancelledRequestIdsRef.current.delete(reqId);
            return;
          }
          if (activeRequestRef.current?.requestId === reqId) {
            activeRequestRef.current = null;
          }
          setIsThinking(false);
          requestThreadMapRef.current.delete(reqId);
          requestMetaMapRef.current.delete(reqId);
          const completedTurn: ChatMessage = {
            id: reqId,
            role: 'assistant',
            content: result.answerMarkdown,
            createdAt: Date.now(),
            isStreaming: false,
            citations: result.citations,
            followUpPrompts: result.followUpPrompts,
            telemetry: result.telemetry,
          };
          updateThreadMessages(targetThreadId, (prev) => {
            const idx = prev.findIndex((m) => m.id === reqId);
            if (idx === -1) return [...prev, completedTurn];
            const copy = [...prev];
            copy[idx] = completedTurn;
            return copy;
          });

          const authUser = getAuthSnapshot().session?.user;
          const resolvedIntent = result.telemetry.intentTier ?? 'in-scope';
          const cloudTelEvent: TelemetryEvent = {
            eventId: reqId,
            threadId: targetThreadId,
            turnIndex,
            timestamp: new Date().toISOString(),
            query,
            responseText: result.answerMarkdown,
            responseStatus: resolvedIntent === 'out-of-scope' ? 'refused' : 'ok',
            category: result.citations[0]?.category ?? currentCat,
            categoryFilter: currentCat,
            intentTier: resolvedIntent,
            executionMode: 'cloud-hybrid',
            engineTier: result.telemetry.engineTier,
            modelLabel: result.telemetry.modelLabel,
            computeBackend: result.telemetry.computeBackend,
            routingMode: settings.routingMode,
            groundingMode: settings.groundingMode,
            responseLengthMode: settings.responseLength,
            detectedLanguage: result.telemetry.detectedLanguage,
            latencyMs: result.telemetry.latencyMs,
            tokensGenerated: result.telemetry.tokensGenerated,
            tokensPerSec: result.telemetry.tokensPerSec,
            networkBytesUsed: result.telemetry.networkBytesUsed,
            topScore: result.telemetry.topScore,
            citedDocuments: result.citations.map((c) => c.documentCode),
            citations: result.citations.map((c) => ({
              sectionId: c.sectionId,
              documentCode: c.documentCode,
              sectionCode: c.sectionCode,
              sectionTitle: c.sectionTitle,
              category: c.category,
              score: c.score,
            })),
            followUpPrompts: result.followUpPrompts,
            originOffline: false,
            failoverFromCloud: false,
            offlinePacksMounted: result.telemetry.opfsShardsMounted,
            kbRevision: adminStateRef.current?.kbRevision,
            ...(appVersion ? { appVersion } : {}),
            devicePlatform,
            isInstalledPwa: installedPwa,
            ...(authUser ? { userEmail: authUser.email, userName: authUser.name } : {}),
          };
          void enqueueTelemetryEvent(cloudTelEvent).then((items) => {
            setPendingTelemetryCount(items.length);
            if (!effectiveOfflineRef.current) {
              void flushPendingTelemetry();
            }
          });
        } catch {
          if (turnAbort.signal.aborted || cancelledRequestIdsRef.current.has(reqId)) {
            cancelledRequestIdsRef.current.delete(reqId);
            return;
          }
          dispatchToLocalWorker(true);
        }
      })();
    },
    [
      threads,
      settings,
      effectiveOffline,
      vaultState.syncedShards.length,
      vaultState.fastPackSynced,
      updateThreadMessages,
      handleStopGeneration,
    ]
  );

  // Consume native PWA /share-target or manifest shortcut (?action=new-chat|vault) once on boot
  const launchConsumedRef = useRef(false);
  useEffect(() => {
    if (launchConsumedRef.current) return;
    launchConsumedRef.current = true;
    const intent = consumeLaunchIntentFromUrl();
    if (intent.action === 'new-chat') {
      handleCreateNewThread();
    } else if (intent.action === 'vault') {
      handleOpenSettings('vault');
    } else if (intent.sharedQuery) {
      launchWasShareTargetRef.current = true;
      setOnboardingStage('done');
      setCurrentRoute('chat');
      window.setTimeout(() => {
        handleSendQuery(intent.sharedQuery!);
      }, 250);
    }
  }, [handleCreateNewThread, handleSendQuery]);

  const handleSubmitFeedback = useCallback(
    (messageId: string, rating: TelemetryFeedbackRating, note?: string, reason?: string) => {
      // Resolve the actual thread owning `messageId` (even if user switched threads mid-session)
      const owningThread =
        threads.find((t) => t.messages.some((m) => m.id === messageId)) ??
        threads.find((t) => t.id === activeThreadIdRef.current) ??
        threads[0];
      const targetTid = owningThread?.id ?? activeThreadIdRef.current;
      const curThread = owningThread;
      const msgIdx = curThread?.messages.findIndex((m) => m.id === messageId) ?? -1;
      const targetMsg = msgIdx >= 0 ? curThread.messages[msgIdx] : null;
      let matchedUserQuery = curThread?.title || 'Field inquiry';
      let matchedTurnIndex = 1;
      if (msgIdx > 0 && curThread) {
        matchedTurnIndex = Math.max(
          1,
          curThread.messages.slice(0, msgIdx).filter((m) => m.role === 'user').length
        );
        for (let i = msgIdx - 1; i >= 0; i -= 1) {
          if (curThread.messages[i].role === 'user') {
            matchedUserQuery = curThread.messages[i].content;
            break;
          }
        }
      }

      updateThreadMessages(targetTid, (prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                feedback: rating,
                feedbackReason: rating === 'down' ? reason : undefined,
                feedbackNote: rating === 'down' ? note : undefined,
              }
            : m
        )
      );

      const authUser = getAuthSnapshot().session?.user;
      const fallbackEvent: TelemetryEvent = {
        eventId: messageId,
        threadId: targetTid,
        turnIndex: matchedTurnIndex,
        timestamp: new Date(targetMsg?.createdAt || Date.now()).toISOString(),
        query: matchedUserQuery,
        responseText: targetMsg?.content || undefined,
        responseStatus:
          targetMsg?.telemetry?.intentTier === 'out-of-scope' ? 'refused' : 'ok',
        category: targetMsg?.citations?.[0]?.category ?? curThread?.categoryFilter ?? 'all',
        categoryFilter: curThread?.categoryFilter ?? 'all',
        intentTier: targetMsg?.telemetry?.intentTier ?? 'in-scope',
        executionMode:
          targetMsg?.telemetry?.engineTier === 'cloud-ai'
            ? 'cloud-hybrid'
            : targetMsg?.telemetry?.failoverFromCloud
              ? 'auto-failover'
              : 'local-offline',
        engineTier: targetMsg?.telemetry?.engineTier,
        modelLabel: targetMsg?.telemetry?.modelLabel || adminStateRef.current.branding.appName,
        computeBackend: targetMsg?.telemetry?.computeBackend,
        detectedLanguage: targetMsg?.telemetry?.detectedLanguage || 'English',
        latencyMs: targetMsg?.telemetry?.latencyMs ?? 0,
        tokensGenerated: targetMsg?.telemetry?.tokensGenerated,
        tokensPerSec: targetMsg?.telemetry?.tokensPerSec,
        topScore: targetMsg?.telemetry?.topScore,
        citedDocuments: (targetMsg?.citations || []).map((c) => c.documentCode),
        citations: (targetMsg?.citations || []).map((c) => ({
          sectionId: c.sectionId,
          documentCode: c.documentCode,
          sectionCode: c.sectionCode,
          sectionTitle: c.sectionTitle,
          category: c.category,
          score: c.score,
        })),
        feedback: rating,
        feedbackReason: rating === 'down' ? reason : undefined,
        feedbackNote: rating === 'down' ? note : undefined,
        feedbackSubmittedAt: new Date().toISOString(),
        originOffline: Boolean(
          targetMsg?.telemetry?.offlineVerified || effectiveOfflineRef.current
        ),
        failoverFromCloud: Boolean(targetMsg?.telemetry?.failoverFromCloud),
        kbRevision: adminStateRef.current?.kbRevision,
        appVersion: updateManifest?.shell.appVersion,
        devicePlatform: detectDevicePlatform(),
        isInstalledPwa: isInstalledPwaDisplay(),
        ...(authUser ? { userEmail: authUser.email, userName: authUser.name } : {}),
      };

      void upsertTelemetryFeedbackInOutbox({
        eventId: messageId,
        feedback: rating,
        feedbackReason: reason,
        feedbackNote: note,
        fallbackEvent,
      }).then((items) => {
        setPendingTelemetryCount(items.length);
        if (!effectiveOfflineRef.current) {
          void flushPendingTelemetry();
        }
      });
    },
    [threads, updateThreadMessages, flushPendingTelemetry, updateManifest]
  );

  const handleActivateNeuralAi = () => {
    if (!workerRef.current) return;
    setAiState((prev) => ({
      ...prev,
      status: 'downloading',
      progressPct: Math.max(1, prev.progressPct),
      statusText: 'Starting offline assistant download...',
      error: null,
    }));
    workerRef.current.postMessage({
      type: 'ACTIVATE_NEURAL_MODEL',
      ...(forceWasmRef.current ? { forceBackend: 'wasm' } : {}),
    } satisfies WorkerRequest);
  };

  const handlePauseOfflineAll = () => {
    prepareAbortedRef.current = true;
    handleCancelSync();
    workerRef.current?.postMessage({ type: 'PAUSE_MODEL_DOWNLOAD' } satisfies WorkerRequest);
    setIsPreparingOffline(false);
    setOfflinePrepStatus('Download paused — progress saved so you can resume anytime.');
  };

  const handlePrepareOfflineAll = async () => {
    if (isPreparingOffline || vaultSyncingModeRef.current !== 'idle') return;
    prepareAbortedRef.current = false;
    setIsPreparingOffline(true);
    try {
      if (!effectiveOfflineRef.current && updateManifest && updateManifest.kb.revision > appliedKbRev) {
        setOfflinePrepStatus('Step 1 of 3 · Checking latest policy updates...');
        await checkAndHotSyncUpdates(false);
      }
      if (prepareAbortedRef.current) return;

      if (!vaultState.fastPackSynced && !effectiveOfflineRef.current) {
        setOfflinePrepStatus('Step 2 of 3 · Saving quick policy index...');
        const fastOk = await handleStartFastSync();
        if (!fastOk || prepareAbortedRef.current) return;
      }
      if (prepareAbortedRef.current) return;

      const currentStale = computeStaleShards(
        vaultState.syncedShards,
        localShardRevs,
        updateManifest
      );
      if (
        (vaultState.syncedShards.length < activeShardCount || currentStale.length > 0) &&
        !effectiveOfflineRef.current
      ) {
        setOfflinePrepStatus(
          currentStale.length > 0
            ? `Step 2 of 3 · Updating ${currentStale.length} offline topic pack(s)...`
            : `Step 2 of 3 · Saving all ${activeShardCount} policy topic packs...`
        );
        const vaultOk = await handleStartFullVaultSync(currentStale);
        if (!vaultOk || prepareAbortedRef.current) return;
      }
      if (prepareAbortedRef.current) return;

      if (
        aiState.status !== 'neural-ready' &&
        aiState.status !== 'downloading' &&
        aiState.status !== 'initializing'
      ) {
        setOfflinePrepStatus(
          aiState.resumeState?.hasPartialDownload
            ? `Step 3 of 3 · Resuming offline assistant (${aiState.resumeState.completedShards + 1}/${aiState.resumeState.totalShards})...`
            : 'Step 3 of 3 · Downloading and starting offline assistant...'
        );
        handleActivateNeuralAi();
      } else {
        setOfflinePrepStatus('Ready to use without internet ✓');
      }
    } finally {
      setIsPreparingOffline(false);
    }
  };

  const handleStartFastSync = async (): Promise<boolean> => {
    if (vaultSyncingModeRef.current !== 'idle') return false;
    vaultSyncingModeRef.current = 'fast';
    const ctrl = new AbortController();
    syncAbortRef.current = ctrl;

    setVaultState((prev) => ({
      ...prev,
      syncingMode: 'fast',
      progressBytes: 0,
      targetBytes: updateManifest?.vault.fastPackBytes || DEFAULT_FAST_PACK_BYTES,
      throughputMBps: 0,
      error: null,
    }));

    try {
      await syncFastIndexPack(ctrl.signal, (written, total, mbps) => {
        setVaultState((prev) => ({
          ...prev,
          progressBytes: written,
          targetBytes: total,
          throughputMBps: mbps,
        }));
      });
      await refreshVaultMetrics();
      vaultSyncingModeRef.current = 'idle';
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        fastPackSyncedAt: new Date().toISOString(),
      }));
      return true;
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      vaultSyncingModeRef.current = 'idle';
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        error: isAbort ? null : err instanceof Error ? err.message : 'Fast sync failed',
      }));
      await refreshVaultMetrics();
      return false;
    } finally {
      vaultSyncingModeRef.current = 'idle';
      syncAbortRef.current = null;
    }
  };

  const handleStartFullVaultSync = async (forceRefreshShardIds: number[] = []): Promise<boolean> => {
    if (vaultSyncingModeRef.current !== 'idle') return false;
    vaultSyncingModeRef.current = 'full-vault';
    const ctrl = new AbortController();
    syncAbortRef.current = ctrl;

    const manifestTotalVaultBytes =
      updateManifest?.vault.shards?.reduce((s, x) => s + x.byteLength, 0) ||
      DEFAULT_TOTAL_VAULT_BYTES;

    setVaultState((prev) => ({
      ...prev,
      syncingMode: 'full-vault',
      progressBytes: prev.totalSyncedShardBytes,
      targetBytes: manifestTotalVaultBytes,
      throughputMBps: 0,
      error: null,
    }));

    try {
      await syncFullVaultCorpus(
        ctrl.signal,
        (info) => {
          setVaultState((prev) => ({
            ...prev,
            currentShardIndex: info.shardIndex,
            syncedShards: info.syncedShards,
            totalSyncedShardBytes: info.totalSyncedShardBytes,
            progressBytes: info.progressBytes,
            targetBytes: info.targetBytes,
            throughputMBps: info.mbps,
          }));
        },
        activeShardCount,
        forceRefreshShardIds,
        updateManifest?.vault ?? null
      );
      if (updateManifest?.vault?.shards) {
        for (const s of updateManifest.vault.shards) {
          saveLocalShardRevision(s.shardId, s.revision);
        }
      }
      setLocalShardRevs(loadLocalShardRevisions());
      await refreshVaultMetrics();
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        currentShardIndex: null,
      }));
      return true;
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        currentShardIndex: null,
        error: isAbort ? null : err instanceof Error ? err.message : 'Policy Vault sync interrupted',
      }));
      await refreshVaultMetrics();
      return false;
    } finally {
      vaultSyncingModeRef.current = 'idle';
      syncAbortRef.current = null;
    }
  };

  const handleSyncSingleShard = async (shardId: number) => {
    if (vaultSyncingModeRef.current !== 'idle') return;
    vaultSyncingModeRef.current = 'single-shard';
    const ctrl = new AbortController();
    syncAbortRef.current = ctrl;
    const shardInfo = updateManifest?.vault.shards.find((s) => s.shardId === shardId);
    const targetRev = shardInfo?.revision ?? adminState.shardRevisions?.[shardId] ?? 2;
    const targetBytes = shardInfo?.byteLength ?? DEFAULT_SHARD_BYTES;

    setVaultState((prev) => ({
      ...prev,
      syncingMode: 'single-shard',
      currentShardIndex: shardId,
      progressBytes: 0,
      targetBytes,
      throughputMBps: 0,
      error: null,
    }));

    try {
      const written = await syncSingleTopicShard(
        shardId,
        targetRev,
        ctrl.signal,
        (bytesWritten, totalBytes, mbps) => {
          setVaultState((prev) => ({
            ...prev,
            progressBytes: bytesWritten,
            targetBytes: totalBytes,
            throughputMBps: mbps,
          }));
        }
      );
      setLocalShardRevs(loadLocalShardRevisions());
      await refreshVaultMetrics();
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        currentShardIndex: null,
      }));
      setPwaUpdateToast(
        `Updated offline topic pack #${shardId + 1} (${(written / 1_000_000).toFixed(2)} MB) ✓`
      );
    } catch (err) {
      setVaultState((prev) => ({
        ...prev,
        syncingMode: 'idle',
        currentShardIndex: null,
        error: err instanceof Error ? err.message : 'Single-shard sync failed',
      }));
    } finally {
      vaultSyncingModeRef.current = 'idle';
      syncAbortRef.current = null;
    }
  };

  const handleCancelSync = () => {
    syncAbortRef.current?.abort();
  };

  const handleInspectOpfs = async (preferredTarget?: 'fast' | number) => {
    const target =
      preferredTarget !== undefined
        ? preferredTarget
        : vaultState.syncedShards.length > 0
          ? vaultState.syncedShards[0]
          : 'fast';
    const sample = await readOpfsSample(target);
    if (sample) {
      setSettingsOpen(false);
      setOpfsSample(sample);
    }
  };

  const handlePurgeVault = async () => {
    await purgeOpfsVault();
    setLocalShardRevs({});
    await refreshVaultMetrics();
  };

  const staleShards = computeStaleShards(
    vaultState.syncedShards,
    localShardRevs,
    updateManifest
  );
  const kbOutdatedCount = updateManifest && updateManifest.kb.revision > appliedKbRev ? 1 : 0;
  const unackedPopupCount = popupNotice ? 1 : 0;
  const pendingUpdateCount =
    (swUpdateWaiting ? 1 : 0) + kbOutdatedCount + staleShards.length + unackedPopupCount;
  const activeChangelog = updateManifest?.changelog ?? adminState.changelog ?? [];

  const isRunningUnifiedDownload =
    isPreparingOffline ||
    vaultState.syncingMode !== 'idle' ||
    aiState.status === 'downloading';

  // Screen Wake Lock guard: keeps device screen awake during long offline AI/Vault downloads
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const navWake = (navigator as any).wakeLock;
    if (!navWake || typeof navWake.request !== 'function') return;

    const acquire = async () => {
      try {
        if (!wakeLockSentinelRef.current) {
          const sentinel = await navWake.request('screen');
          wakeLockSentinelRef.current = sentinel;
          setWakeLockActive(true);
          sentinel.addEventListener?.('release', () => {
            if (wakeLockSentinelRef.current === sentinel) {
              wakeLockSentinelRef.current = null;
            }
            setWakeLockActive(false);
          });
        }
      } catch {
        setWakeLockActive(false);
      }
    };

    const release = async () => {
      if (wakeLockSentinelRef.current) {
        try {
          await wakeLockSentinelRef.current.release();
        } catch {
          // Ignore release errors
        }
        wakeLockSentinelRef.current = null;
      }
      setWakeLockActive(false);
    };

    const onVis = () => {
      if (document.visibilityState === 'visible' && isRunningUnifiedDownload) {
        void acquire();
      }
    };

    if (isRunningUnifiedDownload) {
      void acquire();
      document.addEventListener('visibilitychange', onVis);
    } else {
      void release();
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (!isRunningUnifiedDownload) {
        void release();
      }
    };
  }, [isRunningUnifiedDownload]);

  // Auto-Sensing Guided Offline Onboarding + Post-Flow Native PWA Install Gate
  const isInstalledPwa =
    installApp.isStandalone ||
    (typeof window !== 'undefined' &&
      (window.matchMedia?.('(display-mode: window-controls-overlay)').matches ||
        document.documentElement.dataset.wco === 'on'));

  useEffect(() => {
    if (onboardingStage !== 'idle') return;
    if (currentRoute !== 'chat' || effectiveOffline || launchWasShareTargetRef.current) return;
    if (!workerAuditDone || !vaultAuditDone || !manifestAuditDone || !adminAuditDone) return;
    if (isOnboardingDoneInSession()) {
      setOnboardingStage('done');
      return;
    }

    const kbNeedsSync = Boolean(updateManifest && updateManifest.kb.revision > appliedKbRev);
    const vaultNeedsSync =
      !vaultState.fastPackSynced ||
      vaultState.syncedShards.length < activeShardCount ||
      staleShards.length > 0;
    const gemmaNeedsSync = aiState.status !== 'neural-ready' && !aiState.cachedInBrowser;

    if (kbNeedsSync || vaultNeedsSync || gemmaNeedsSync) {
      setOnboardingStage('offline-setup');
    } else if (!isInstalledPwa) {
      setOnboardingStage('install-pwa');
    } else {
      markOnboardingDoneInSession();
      setOnboardingStage('done');
    }
  }, [
    onboardingStage,
    currentRoute,
    effectiveOffline,
    workerAuditDone,
    vaultAuditDone,
    manifestAuditDone,
    adminAuditDone,
    updateManifest,
    appliedKbRev,
    vaultState.fastPackSynced,
    vaultState.syncedShards.length,
    activeShardCount,
    staleShards.length,
    aiState.status,
    aiState.cachedInBrowser,
    isInstalledPwa,
  ]);

  // Ensure manifest/admin audits never stall onboarding past 1.6s on slow networks
  useEffect(() => {
    if (manifestAuditDone && adminAuditDone) return;
    const t = window.setTimeout(() => {
      setManifestAuditDone(true);
      setAdminAuditDone(true);
    }, 1600);
    return () => window.clearTimeout(t);
  }, [manifestAuditDone, adminAuditDone]);

  const handleAdvanceAfterOfflineOnboarding = () => {
    if (!isInstalledPwa) {
      setOnboardingStage('install-pwa');
    } else {
      markOnboardingDoneInSession();
      setOnboardingStage('done');
    }
  };

  const handleFinishInstallGate = () => {
    markOnboardingDoneInSession();
    setOnboardingStage('done');
  };

  // Keep native OS App Badge synchronized with pending updates
  useEffect(() => {
    syncAppBadge(pendingUpdateCount);
  }, [pendingUpdateCount]);

  const handleOpenPolicy = (sectionId: string) => {
    const found =
      adminState.sections.find((s) => s.id === sectionId) ??
      STARTER_POLICY_SECTIONS.find((s) => s.id === sectionId) ??
      null;
    setActivePolicy(found);
  };

  const handleOpenUpdatesAction = () => {
    if (popupNotice) {
      setPopupOpen(true);
    } else {
      setUpdateModalOpen(true);
      if (!effectiveOffline) {
        void checkAndHotSyncUpdates(false);
      }
    }
  };

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 900) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setDesktopSidebarOpen((v) => !v);
    }
  };

  const activeBanner =
    adminState.branding.broadcastBanner || adminState.config.organizationBanner || '';
  const canAccessAdmin = Boolean(adminState.auth.authenticated);

  return (
    <>
      {currentRoute === 'admin' ? (
        !adminAuditDone && !canAccessAdmin ? (
          <div className="admin-restricted-shell" id="admin-access-loading">
            <div className="admin-restricted-card">
              <h2>Checking Admin Access…</h2>
              <p className="vault-desc">Verifying your account permissions.</p>
            </div>
          </div>
        ) : !canAccessAdmin ? (
          <div className="admin-restricted-shell" id="admin-access-denied">
            <div className="admin-restricted-card">
              <img
                src={adminState.branding.logoDataUrl || '/icons/icon.svg'}
                alt={`${adminState.branding.appName} emblem`}
                className="brand-emblem"
                width={38}
                height={38}
              />
              <h2>Admin Access Required</h2>
              <p className="vault-desc">
                Your signed-in account (
                <strong>{adminState.auth.operatorEmail || getAuthSnapshot().session?.user?.email || 'current user'}</strong>
                ) does not have an administrator role for {adminState.branding.appName}. Contact a
                Super Admin if you need access to manage policies or review usage reports.
              </p>
              <button
                id="btn-denied-back-to-chat"
                type="button"
                className="btn-primary"
                onClick={() => handleNavigateRoute('chat')}
              >
                Back to Chat
              </button>
            </div>
          </div>
        ) : (
        <AdminConsole
          adminState={adminState}
          updateManifest={updateManifest}
          aiState={aiState}
          vaultState={vaultState}
          effectiveOffline={effectiveOffline}
          pendingTelemetryCount={pendingTelemetryCount}
          onSyncTelemetryNow={flushPendingTelemetry}
          swUpdateWaiting={swUpdateWaiting}
          onApplyAppUpdate={applyWaitingServiceWorkerUpdate}
          themePreference={effectiveThemePreference}
          onChangeTheme={handleChangeTheme}
          onNavigateToChat={() => handleNavigateRoute('chat')}
          onCreateSection={handleAdminCreateSection}
          onUpdateSection={handleAdminUpdateSection}
          onDeleteSection={handleAdminDeleteSection}
          onSaveCategories={handleAdminSaveCategories}
          onResetKb={handleAdminResetKb}
          onSaveGovernance={handleAdminSaveGovernance}
          onSaveBranding={handleAdminSaveBranding}
          onResetBranding={handleAdminResetBranding}
          onExportBackup={handleExportAdminBackup}
          onImportBackup={handleImportAdminBackup}
          onOpenPolicyPreview={handleOpenPolicy}
          onActivateNeuralAi={handleActivateNeuralAi}
          onStartFastSync={() => void handleStartFastSync()}
          onStartFull200MbSync={() => void handleStartFullVaultSync()}
          onBumpShardRevision={handleBumpShardRevision}
          onPublishSystemRelease={handlePublishSystemRelease}
        />
        )
      ) : (
        <div className="app-outer-shell">
          <ChatSidebar
            branding={adminState.branding}
            desktopOpen={desktopSidebarOpen}
            mobileOpen={mobileSidebarOpen}
            onCloseMobile={() => setMobileSidebarOpen(false)}
            threads={threads}
            activeThreadId={activeThread?.id ?? activeThreadId}
            onSelectThread={(id) => setActiveThreadId(id)}
            onNewThread={handleCreateNewThread}
            onDeleteThread={handleDeleteThread}
            aiState={aiState}
            vaultState={vaultState}
            totalShardCount={activeShardCount}
            effectiveOffline={effectiveOffline}
            isPreparingOffline={isPreparingOffline}
            offlinePrepStatus={offlinePrepStatus}
            onPrepareOfflineAll={() => void handlePrepareOfflineAll()}
            onActivateNeuralAi={handleActivateNeuralAi}
            onOpenVault={() => handleOpenSettings('vault')}
            onOpenSettings={() => handleOpenSettings('chat')}
            canAccessAdmin={canAccessAdmin}
            onOpenAdmin={() => handleNavigateRoute('admin')}
            onOpenUpdates={handleOpenUpdatesAction}
            appliedKbRevision={appliedKbRev}
            pendingUpdateCount={pendingUpdateCount}
            themePreference={effectiveThemePreference}
            onChangeTheme={handleChangeTheme}
            canInstallApp={installApp.canInstall}
            isStandalone={installApp.isStandalone}
            onInstallApp={() => void handleInstallAppClick()}
          />

          <div className={`workspace-column ${!desktopSidebarOpen ? 'sidebar-collapsed' : ''}`}>
            <HeaderBar
              branding={adminState.branding}
              activeThreadTitle={activeThread?.title || 'New inquiry'}
              hasMessages={messages.length > 0}
              onToggleSidebar={handleToggleSidebar}
              browserOnline={browserOnline}
              simulatedOffGrid={simulatedOffGrid}
              onToggleSimulatedOffGrid={handleToggleSimulatedOffGrid}
              aiState={aiState}
              routingMode={settings.routingMode}
              onOpenUpdates={handleOpenUpdatesAction}
              pendingUpdateCount={pendingUpdateCount}
            />

            <div className="inset-stage" id="main-inset-stage">
              {pwaUpdateToast && (
                <div id="pwa-update-toast" className="pwa-update-toast" role="status">
                  <span>{pwaUpdateToast}</span>
                  <button
                    id="btn-toast-whats-new"
                    type="button"
                    className="btn-secondary compact"
                    onClick={() => setUpdateModalOpen(true)}
                  >
                    Updates
                  </button>
                  <button
                    type="button"
                    className="btn-secondary compact"
                    onClick={() => setPwaUpdateToast(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {activeBanner && activeBanner !== dismissedBannerText && (
                <div id="org-broadcast-banner" className="org-banner-strip" role="status">
                  <span>{activeBanner}</span>
                  <button
                    id="btn-dismiss-broadcast-banner"
                    type="button"
                    className="org-banner-dismiss-btn"
                    aria-label="Dismiss broadcast banner"
                    title="Dismiss announcement"
                    onClick={() => setDismissedBannerText(activeBanner)}
                  >
                    <IconClose size={14} />
                  </button>
                </div>
              )}

              <ChatWorkspace
                branding={adminState.branding}
                categories={adminState.categories}
                activeGuideCount={adminState.stats.enabledSections}
                totalShardCount={activeShardCount}
                cloudAiAvailable={cloudAiAvailable}
                messages={messages}
                categoryFilter={categoryFilter}
                onSelectCategoryFilter={handleSelectCategoryFilter}
                onSendQuery={handleSendQuery}
                onStopGeneration={handleStopGeneration}
                onOpenCitation={handleOpenPolicy}
                onSubmitFeedback={handleSubmitFeedback}
                isThinking={isThinking}
                aiState={aiState}
                vaultState={vaultState}
                effectiveOffline={effectiveOffline}
                isPreparingOffline={isPreparingOffline}
                routingMode={settings.routingMode}
                activeTurnRoute={activeTurnRoute}
                onPrepareOfflineAll={() => void handlePrepareOfflineAll()}
                onActivateNeuralAi={handleActivateNeuralAi}
                onOpenVaultSettings={() => handleOpenSettings('vault')}
              />
            </div>
          </div>

          <SettingsModal
            open={settingsOpen}
            activeTab={settingsTab}
            onChangeTab={setSettingsTab}
            onClose={() => setSettingsOpen(false)}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            aiState={aiState}
            vaultState={vaultState}
            effectiveOffline={effectiveOffline}
            simulatedOffGrid={simulatedOffGrid}
            onToggleSimulatedOffGrid={handleToggleSimulatedOffGrid}
            onActivateNeuralAi={handleActivateNeuralAi}
            onStartFastSync={() => void handleStartFastSync()}
            onStartFull200MbSync={() => void handleStartFullVaultSync()}
            onCancelSync={handleCancelSync}
            onInspectOpfs={handleInspectOpfs}
            onPurgeVault={handlePurgeVault}
            onOpenPolicy={handleOpenPolicy}
            onOpenAdmin={() => handleNavigateRoute('admin')}
            canAccessAdmin={canAccessAdmin}
            categories={adminState.categories}
            vaultManifest={updateManifest?.vault ?? null}
            policySections={adminState.sections}
            onResetChat={handleResetCurrentChat}
          />

          <InstallGuideModal
            open={installGuideOpen}
            appName={adminState.branding.appName}
            env={installApp.env}
            onClose={() => setInstallGuideOpen(false)}
          />
        </div>
      )}

      <OfflineOnboardingModal
        open={currentRoute === 'chat' && onboardingStage === 'offline-setup'}
        branding={adminState.branding}
        aiState={aiState}
        vaultState={vaultState}
        vaultManifest={updateManifest?.vault ?? null}
        totalGuideCount={adminState.sections.length}
        kbUpToDate={!updateManifest || updateManifest.kb.revision <= appliedKbRev}
        appliedKbRevision={appliedKbRev}
        remoteKbRevision={updateManifest?.kb.revision ?? appliedKbRev}
        staleShards={staleShards}
        isRunningAll={isPreparingOffline}
        activeStepText={offlinePrepStatus}
        wakeLockActive={wakeLockActive}
        onDownloadAll={() => void handlePrepareOfflineAll()}
        onPauseAll={handlePauseOfflineAll}
        onCompleteContinue={handleAdvanceAfterOfflineOnboarding}
        onConfirmOnlineOnly={handleAdvanceAfterOfflineOnboarding}
      />

      <PwaInstallGateModal
        open={currentRoute === 'chat' && onboardingStage === 'install-pwa'}
        branding={adminState.branding}
        canPrompt={installApp.canPrompt}
        env={installApp.env}
        onTriggerInstall={installApp.install}
        onContinueInBrowser={handleFinishInstallGate}
      />

      <PwaUpdatePopup
        open={
          popupOpen &&
          onboardingStage !== 'offline-setup' &&
          onboardingStage !== 'install-pwa'
        }
        notice={popupNotice}
        onApply={() => {
          if (!popupNotice) return;
          ackSysKeyRef.current = popupNotice.systemKey;
          ackKbRevRef.current = popupNotice.kbRevision;
          ackBrandRevRef.current = popupNotice.brandingRevision;
          saveAckReleaseState(
            popupNotice.systemKey,
            popupNotice.kbRevision,
            popupNotice.brandingRevision
          );
          const wasSystem = popupNotice.kind === 'system';
          setPopupOpen(false);
          setPopupNotice(null);
          if (wasSystem) {
            void applySystemUpdateAndReload();
          }
        }}
        onDismissLater={() => {
          setPopupOpen(false);
        }}
        onOpenFullChangelog={() => {
          setPopupOpen(false);
          setUpdateModalOpen(true);
        }}
      />

      <UpdateCenterModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        manifest={updateManifest}
        branding={adminState.branding}
        categories={adminState.categories}
        appliedKbRevision={appliedKbRev}
        appliedBrandingRevision={appliedBrandingRev}
        swUpdateWaiting={swUpdateWaiting}
        staleShards={staleShards}
        aiState={aiState}
        vaultState={vaultState}
        effectiveOffline={effectiveOffline}
        isChecking={isCheckingUpdates}
        changelog={activeChangelog}
        onCheckAndSyncAll={async () => {
          await checkAndHotSyncUpdates(true);
          await flushPendingTelemetry();
          for (const sid of staleShards) {
            await handleSyncSingleShard(sid);
          }
        }}
        onApplySwUpdate={() => applyWaitingServiceWorkerUpdate()}
        onSyncSingleShard={handleSyncSingleShard}
      />

      <PolicyReaderModal
        section={activePolicy}
        onCloseSection={() => setActivePolicy(null)}
        onAskAboutSection={(q) => {
          if (currentRoute === 'admin') {
            handleNavigateRoute('chat');
          }
          handleSendQuery(q);
        }}
        opfsSample={opfsSample}
        onCloseOpfsSample={() => setOpfsSample(null)}
        fastPackSynced={vaultState.fastPackSynced}
        syncedShards={vaultState.syncedShards}
        categories={adminState.categories}
        onSelectOpfsTarget={handleInspectOpfs}
      />
    </>
  );
};
