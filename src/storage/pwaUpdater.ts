import type {
  AdminConsoleState,
  PwaUpdateManifest,
  ReleaseBumpType,
} from '../types';
import { inspectApiAuthFailure } from '../auth/session';

const APPLIED_KB_META_KEY = 'offgridpwa_applied_kb_meta_v1';
const APPLIED_BRANDING_META_KEY = 'offgridpwa_applied_branding_meta_v1';
const ACK_RELEASE_KEY = 'offgridpwa_ack_release_v1';
const UPDATE_APPLIED_STORAGE_KEY = 'offgridpwa_update_applied_at';
const BROADCAST_CHANNEL_NAME = 'offgridpwa-pwa-updates';

export interface AckReleaseState {
  initialized: boolean;
  systemKey: string;
  kbRevision: number;
  brandingRevision: number;
}

export function loadAckReleaseState(): AckReleaseState {
  try {
    const raw = localStorage.getItem(ACK_RELEASE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AckReleaseState>;
      if (typeof parsed.systemKey === 'string' && typeof parsed.kbRevision === 'number') {
        return {
          initialized: true,
          systemKey: parsed.systemKey,
          kbRevision: parsed.kbRevision,
          brandingRevision:
            typeof parsed.brandingRevision === 'number' ? parsed.brandingRevision : 1,
        };
      }
    }
  } catch {
    // Ignore
  }
  return {
    initialized: false,
    systemKey: '',
    kbRevision: 1,
    brandingRevision: 1,
  };
}

export function saveAckReleaseState(
  systemKey: string,
  kbRevision: number,
  brandingRevision = 1
): AckReleaseState {
  const next: AckReleaseState = {
    initialized: true,
    systemKey,
    kbRevision,
    brandingRevision,
  };
  try {
    localStorage.setItem(ACK_RELEASE_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export interface AppliedKbMeta {
  revision: number;
  hash: string;
  syncedAt: string;
}

export function loadAppliedKbMeta(): AppliedKbMeta {
  try {
    const raw = localStorage.getItem(APPLIED_KB_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppliedKbMeta>;
      if (typeof parsed.revision === 'number' && typeof parsed.hash === 'string') {
        return {
          revision: parsed.revision,
          hash: parsed.hash,
          syncedAt: parsed.syncedAt || new Date().toISOString(),
        };
      }
    }
  } catch {
    // Fallback below
  }
  return {
    revision: 1,
    hash: '',
    syncedAt: new Date().toISOString(),
  };
}

export function saveAppliedKbMeta(revision: number, hash: string): AppliedKbMeta {
  const meta: AppliedKbMeta = {
    revision,
    hash,
    syncedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(APPLIED_KB_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore
  }
  return meta;
}

export function loadAppliedBrandingMeta(): AppliedKbMeta {
  try {
    const raw = localStorage.getItem(APPLIED_BRANDING_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppliedKbMeta>;
      if (typeof parsed.revision === 'number' && typeof parsed.hash === 'string') {
        return {
          revision: parsed.revision,
          hash: parsed.hash,
          syncedAt: parsed.syncedAt || new Date().toISOString(),
        };
      }
    }
  } catch {
    // Fallback
  }
  return { revision: 1, hash: '', syncedAt: new Date().toISOString() };
}

export function saveAppliedBrandingMeta(revision: number, hash: string): AppliedKbMeta {
  const meta: AppliedKbMeta = {
    revision,
    hash,
    syncedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(APPLIED_BRANDING_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore
  }
  return meta;
}

export async function fetchFivePlaneManifest(): Promise<PwaUpdateManifest | null> {
  try {
    const res = await fetch('/api/updates/manifest', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
      await inspectApiAuthFailure(res);
      return null;
    }
    if (res.ok && !res.redirected && !res.headers.get('x-goog-iap-generated-response')) {
      const data = (await res.json()) as PwaUpdateManifest;
      if (data && data.kb && typeof data.kb.revision === 'number') {
        return data;
      }
    }
  } catch {
    // Offline
  }
  return null;
}

// Backwards-compatible alias
export const fetchFourPlaneManifest = fetchFivePlaneManifest;

export async function bumpRemoteShardRevision(
  shardId: number
): Promise<{ newRevision: number; state: AdminConsoleState } | null> {
  const res = await fetch(`/api/admin/vault/shards/${shardId}/bump`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  if (await inspectApiAuthFailure(res)) return null;
  if (!res.ok || res.redirected) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(errJson.message || errJson.error || `Could not update pack (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    newRevision: number;
    state: AdminConsoleState;
  };
  broadcastPwaUpdateSignal({ plane: 'vault', shardId, revision: data.newRevision });
  return data;
}

export async function publishSystemReleaseUpdate(params: {
  releaseType: ReleaseBumpType;
  title: string;
  summary: string;
  highlights: string[];
}): Promise<{ manifest: PwaUpdateManifest; state: AdminConsoleState } | null> {
  const res = await fetch('/api/admin/system-release', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (await inspectApiAuthFailure(res)) return null;
  if (!res.ok || res.redirected) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(errJson.message || errJson.error || `Could not publish release (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    manifest: PwaUpdateManifest;
    state: AdminConsoleState;
  };
  broadcastPwaUpdateSignal({ plane: 'system', version: data.manifest.shell.appVersion });
  return data;
}

export function connectServerUpdateStream(
  onManifest: (manifest: PwaUpdateManifest) => void,
  onTelemetryUpdated?: () => void
): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  try {
    let consecutiveErrors = 0;
    const es = new EventSource('/api/updates/stream', { withCredentials: true });
    es.addEventListener('open', () => {
      consecutiveErrors = 0;
    });
    es.addEventListener('manifest', (evt: MessageEvent) => {
      consecutiveErrors = 0;
      try {
        const mf = JSON.parse(String(evt.data)) as PwaUpdateManifest;
        if (mf && mf.shell && mf.kb) {
          onManifest(mf);
        }
      } catch {
        // Ignore malformed frame
      }
    });
    if (onTelemetryUpdated) {
      es.addEventListener('telemetry_updated', () => {
        consecutiveErrors = 0;
        onTelemetryUpdated();
      });
    }
    es.addEventListener('error', () => {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 5 || es.readyState === EventSource.CLOSED) {
        es.close();
      }
    });
    return () => {
      es.close();
    };
  } catch {
    return () => {};
  }
}

export function syncAppBadge(pendingCount: number): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (pendingCount > 0 && typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(pendingCount).catch(() => {});
    } else if (typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge().catch(() => {});
    }
  } catch {
    // Progressive enhancement only
  }
}

export async function probeWorkerVersionInfo(
  worker: ServiceWorker | null | undefined,
  timeoutMs = 1200
): Promise<{ version?: string; buildId?: string } | null> {
  if (!worker || typeof worker.postMessage !== 'function' || typeof MessageChannel === 'undefined') {
    return null;
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: { version?: string; buildId?: string } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    try {
      const ch = new MessageChannel();
      ch.port1.onmessage = (evt) => {
        const d = evt.data;
        if (d && typeof d === 'object') {
          done({
            version: typeof d.version === 'string' ? d.version : undefined,
            buildId: typeof d.buildId === 'string' ? d.buildId : undefined,
          });
        } else {
          done(null);
        }
      };
      worker.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
    } catch {
      done(null);
    }
  });
}

export function waitForWorkerActivation(
  worker: ServiceWorker,
  timeoutMs = 6000
): Promise<boolean> {
  if (worker.state === 'activated') return Promise.resolve(true);
  if (worker.state === 'redundant') return Promise.resolve(false);
  const container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      container?.removeEventListener('controllerchange', onControllerChange);
      container?.removeEventListener('message', onSwMessage);
      worker.removeEventListener('statechange', onStateChange);
      resolve(ok);
    };
    const onControllerChange = () => {
      if (!container?.controller || container.controller === worker) finish(true);
    };
    const onSwMessage = (e: MessageEvent) => {
      if (e.data?.type === 'SW_ACTIVATED') finish(true);
    };
    const onStateChange = () => {
      if (worker.state === 'activated') finish(true);
      else if (worker.state === 'redundant') finish(false);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    container?.addEventListener('controllerchange', onControllerChange);
    container?.addEventListener('message', onSwMessage);
    worker.addEventListener('statechange', onStateChange);
  });
}

export async function applySystemUpdateAndReload(): Promise<void> {
  try {
    localStorage.setItem(UPDATE_APPLIED_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore
  }
  broadcastPwaUpdateSignal({ type: 'PWA_UPDATE_APPLIED' });

  if (activeSwRegistration?.waiting) {
    const waiting = activeSwRegistration.waiting;
    try {
      sessionStorage.setItem('offgridpwa_sw_apply_pending', '1');
    } catch {
      // Ignore
    }
    const activated = waitForWorkerActivation(waiting, 5000);
    waiting.postMessage({ type: 'SKIP_WAITING' });
    await activated;
    try {
      sessionStorage.removeItem('offgridpwa_sw_apply_pending');
    } catch {
      // Ignore
    }
    window.location.reload();
    return;
  }

  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith('offgridpwa-shell-')).map((k) => caches.delete(k))
      );
    }
  } catch {
    // Ignore
  }
  window.location.reload();
}

export function computeStaleShards(
  syncedShards: number[],
  localShardRevisions: Record<number, number>,
  manifest: PwaUpdateManifest | null
): number[] {
  if (!manifest || !manifest.vault?.shards) return [];
  const syncedSet = new Set(syncedShards);
  const stale: number[] = [];
  for (const s of manifest.vault.shards) {
    if (!syncedSet.has(s.shardId)) continue;
    const localRev = localShardRevisions[s.shardId] ?? 1;
    if (s.revision > localRev) {
      stale.push(s.shardId);
    }
  }
  return stale.sort((a, b) => a - b);
}

export function broadcastPwaUpdateSignal(payload: Record<string, unknown>): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    ch.postMessage({ ...payload, ts: Date.now() });
    ch.close();
  } catch {
    // Ignore
  }
}

export function subscribePwaUpdateSignals(
  onSignal: (payload: Record<string, unknown>) => void
): () => void {
  const cleanups: Array<() => void> = [];
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      ch.onmessage = (evt: MessageEvent) => {
        if (evt.data && typeof evt.data === 'object') {
          onSignal(evt.data as Record<string, unknown>);
        }
      };
      cleanups.push(() => ch.close());
    } catch {
      // Ignore
    }
  }
  if (typeof window !== 'undefined') {
    const onStorage = (evt: StorageEvent) => {
      if (evt.key === UPDATE_APPLIED_STORAGE_KEY) {
        onSignal({ type: 'PWA_UPDATE_APPLIED' });
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));
  }
  return () => {
    cleanups.forEach((fn) => fn());
  };
}

/**
 * Parses incoming native OS Share Target (`/share-target?title=&text=&url=`) or
 * manifest Shortcut (`/?action=new-chat|vault`) launch parameters and cleans the URL.
 */
export function consumeLaunchIntentFromUrl(): {
  sharedQuery: string | null;
  action: 'new-chat' | 'vault' | null;
} {
  if (typeof window === 'undefined') return { sharedQuery: null, action: null };
  try {
    const url = new URL(window.location.href);
    if (url.pathname === '/share-target') {
      const title = url.searchParams.get('title')?.trim() || '';
      const text = url.searchParams.get('text')?.trim() || '';
      const sharedUrl = url.searchParams.get('url')?.trim() || '';
      const parts = [title, text, sharedUrl].filter(Boolean);
      window.history.replaceState({}, '', '/');
      if (parts.length > 0) {
        return {
          sharedQuery: `Please verify this against our official policies:\n${parts.join('\n')}`.slice(
            0,
            1000
          ),
          action: null,
        };
      }
    }

    const actionParam = url.searchParams.get('action');
    if (actionParam === 'new-chat' || actionParam === 'vault') {
      url.searchParams.delete('action');
      const nextSearch = url.searchParams.toString();
      window.history.replaceState(
        {},
        '',
        `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}`
      );
      return { sharedQuery: null, action: actionParam };
    }
  } catch {
    // Ignore
  }
  return { sharedQuery: null, action: null };
}

// Native Service Worker Waiting Lifecycle Controller (Plane 1: App Shell)
let activeSwRegistration: ServiceWorkerRegistration | null = null;
const swListeners = new Set<(waitingReady: boolean) => void>();

function notifySwListeners(waitingReady: boolean): void {
  for (const fn of swListeners) fn(waitingReady);
}

export function initNativePwaServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  let reloadingOnControllerChange = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadingOnControllerChange) return;
    if (sessionStorage.getItem('offgridpwa_sw_apply_pending') === '1') {
      reloadingOnControllerChange = true;
      sessionStorage.removeItem('offgridpwa_sw_apply_pending');
      window.location.reload();
    }
  });

  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    if (event.data && event.data.type === 'SW_ACTIVATED') {
      notifySwListeners(false);
    }
  });

  const registerNow = async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      activeSwRegistration = reg;
      if (reg.waiting && reg.active) {
        notifySwListeners(true);
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            notifySwListeners(true);
          }
        });
      });
    } catch {
      // Ignore SW registration failure in non-HTTPS contexts
    }
  };

  if (document.readyState === 'complete') {
    void registerNow();
  } else {
    window.addEventListener('load', () => void registerNow(), { once: true });
  }
}

export function subscribeSwWaitingState(cb: (waiting: boolean) => void): () => void {
  swListeners.add(cb);
  if (activeSwRegistration?.waiting) {
    cb(true);
  }
  return () => {
    swListeners.delete(cb);
  };
}

export async function checkServiceWorkerUpdate(): Promise<boolean> {
  if (!activeSwRegistration) return false;
  try {
    await activeSwRegistration.update();
    const hasWaiting = Boolean(activeSwRegistration.waiting && activeSwRegistration.active);
    notifySwListeners(hasWaiting);
    return hasWaiting;
  } catch {
    return false;
  }
}

export function applyWaitingServiceWorkerUpdate(): void {
  void applySystemUpdateAndReload();
}
