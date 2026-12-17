import type {
  FeedbackReviewStatus,
  TelemetryAnalyticsSummary,
  TelemetryEvent,
  TelemetryFeedbackRating,
  TelemetryQueryFilters,
} from '../types';
import { inspectApiAuthFailure } from '../auth/session';

const OUTBOX_LOCAL_KEY = 'offgridpwa_telemetry_outbox_v1';
const OPFS_OUTBOX_DIR = 'offgridpwa-telemetry-outbox';
const OPFS_OUTBOX_FILE = 'outbox.json';
const TELEMETRY_LIVE_CHANNEL = 'offgridpwa-telemetry-live';
const MAX_LOCAL_OUTBOX = 250;
const MAX_BATCH_EVENTS_PER_POST = 20;
const MAX_BATCH_PAYLOAD_BYTES = 450_000;

let inFlightFlush: Promise<{ flushedCount: number; remainingCount: number }> | null = null;
let flushFollowUpRequested = false;
let opfsWriteChain: Promise<void> = Promise.resolve();
const telemetryLiveListeners = new Set<() => void>();

export function notifyTelemetryLiveUpdate(options?: { broadcastCrossTab?: boolean }): void {
  for (const listener of Array.from(telemetryLiveListeners)) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
  if (options?.broadcastCrossTab !== false && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(TELEMETRY_LIVE_CHANNEL);
      ch.postMessage({ type: 'TELEMETRY_UPDATED', ts: Date.now() });
      ch.close();
    } catch {
      // Ignore BroadcastChannel errors
    }
  }
}

export function subscribeTelemetryLiveUpdates(onUpdate: () => void): () => void {
  telemetryLiveListeners.add(onUpdate);
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(TELEMETRY_LIVE_CHANNEL);
      channel.onmessage = (evt: MessageEvent) => {
        if (evt.data && evt.data.type === 'TELEMETRY_UPDATED') {
          onUpdate();
        }
      };
    } catch {
      channel = null;
    }
  }
  return () => {
    telemetryLiveListeners.delete(onUpdate);
    try {
      channel?.close();
    } catch {
      // Ignore
    }
  };
}

export function detectDevicePlatform(): string {
  if (typeof navigator === 'undefined') return 'Unknown';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown';
}

export function isInstalledPwaDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches
    ) {
      return true;
    }
    const nav = navigator as Navigator & { standalone?: boolean };
    return Boolean(nav.standalone);
  } catch {
    return false;
  }
}

function isOpfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

export function loadTelemetryOutbox(): TelemetryEvent[] {
  try {
    const raw = localStorage.getItem(OUTBOX_LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TelemetryEvent[]) : [];
  } catch {
    return [];
  }
}

async function writeOutboxToOpfs(events: TelemetryEvent[]): Promise<void> {
  if (!isOpfsAvailable()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_OUTBOX_DIR, { create: true });
    const fh = await dir.getFileHandle(OPFS_OUTBOX_FILE, { create: true });
    const writable = await fh.createWritable();
    await writable.write(
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        events,
      })
    );
    await writable.close();
  } catch {
    // OPFS mirror is best-effort; localStorage remains primary fallback
  }
}

export async function readOutboxFromOpfs(): Promise<TelemetryEvent[]> {
  if (!isOpfsAvailable()) return [];
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_OUTBOX_DIR, { create: false });
    const fh = await dir.getFileHandle(OPFS_OUTBOX_FILE, { create: false });
    const file = await fh.getFile();
    const parsed = JSON.parse(await file.text()) as { events?: unknown };
    return Array.isArray(parsed?.events) ? (parsed.events as TelemetryEvent[]) : [];
  } catch {
    return [];
  }
}

function saveOutboxLocal(events: TelemetryEvent[]): TelemetryEvent[] {
  const trimmed = events.slice(-MAX_LOCAL_OUTBOX);
  try {
    localStorage.setItem(OUTBOX_LOCAL_KEY, JSON.stringify(trimmed));
  } catch {
    // If localStorage is near quota due to long answers, store compact preview locally while OPFS holds full text
    try {
      const compact = trimmed.map((ev) => ({
        ...ev,
        responseText: ev.responseText ? ev.responseText.slice(0, 1200) : undefined,
      }));
      localStorage.setItem(OUTBOX_LOCAL_KEY, JSON.stringify(compact));
    } catch {
      // Ignore quota errors
    }
  }
  return trimmed;
}

async function persistOutbox(events: TelemetryEvent[]): Promise<TelemetryEvent[]> {
  const saved = saveOutboxLocal(events);
  // Serialize OPFS writes and always mirror the latest localStorage snapshot so rapid updates never race
  opfsWriteChain = opfsWriteChain
    .catch(() => {})
    .then(() => writeOutboxToOpfs(loadTelemetryOutbox()));
  await opfsWriteChain;
  return saved;
}

export async function hydrateTelemetryOutboxFromOpfs(): Promise<TelemetryEvent[]> {
  const local = loadTelemetryOutbox();
  const opfs = await readOutboxFromOpfs();
  if (opfs.length === 0) return local;

  const byId = new Map<string, TelemetryEvent>();
  for (const ev of opfs) {
    if (ev?.eventId) byId.set(ev.eventId, ev);
  }
  for (const ev of local) {
    if (ev?.eventId) {
      const prev = byId.get(ev.eventId);
      if (prev) {
        // Keep fuller responseText from OPFS if localStorage stored a compacted fallback
        const longerResponse =
          (prev.responseText?.length ?? 0) >= (ev.responseText?.length ?? 0)
            ? prev.responseText
            : ev.responseText;
        byId.set(ev.eventId, {
          ...prev,
          ...ev,
          ...(longerResponse !== undefined ? { responseText: longerResponse } : {}),
        });
      } else {
        byId.set(ev.eventId, ev);
      }
    }
  }
  const merged = Array.from(byId.values());
  return persistOutbox(merged);
}

export async function enqueueTelemetryEvent(event: TelemetryEvent): Promise<TelemetryEvent[]> {
  const current = loadTelemetryOutbox();
  const idx = current.findIndex((e) => e.eventId === event.eventId);
  const next = [...current];
  if (idx >= 0) {
    const prev = next[idx];
    next[idx] = {
      ...prev,
      ...event,
      responseText: event.responseText ?? prev.responseText,
      originOffline: prev.originOffline || event.originOffline,
    };
  } else {
    next.push(event);
  }
  return persistOutbox(next);
}

export async function upsertTelemetryFeedbackInOutbox(params: {
  eventId: string;
  feedback: TelemetryFeedbackRating;
  feedbackReason?: string;
  feedbackNote?: string;
  fallbackEvent: TelemetryEvent;
}): Promise<TelemetryEvent[]> {
  const current = loadTelemetryOutbox();
  const idx = current.findIndex((e) => e.eventId === params.eventId);
  const next = [...current];
  const submittedAt = new Date().toISOString();
  if (idx >= 0) {
    const prev = next[idx];
    next[idx] = {
      ...prev,
      responseText: prev.responseText ?? params.fallbackEvent.responseText,
      citations:
        prev.citations && prev.citations.length > 0
          ? prev.citations
          : params.fallbackEvent.citations,
      feedback: params.feedback,
      feedbackReason: params.feedback === 'down' ? params.feedbackReason : undefined,
      feedbackNote: params.feedback === 'down' ? params.feedbackNote : undefined,
      feedbackSubmittedAt: submittedAt,
      originOffline: prev.originOffline || params.fallbackEvent.originOffline,
    };
  } else {
    next.push({
      ...params.fallbackEvent,
      feedback: params.feedback,
      feedbackReason: params.feedback === 'down' ? params.feedbackReason : undefined,
      feedbackNote: params.feedback === 'down' ? params.feedbackNote : undefined,
      feedbackSubmittedAt: submittedAt,
    });
  }
  return persistOutbox(next);
}

function sliceSyncBatch(events: TelemetryEvent[]): TelemetryEvent[] {
  const batch: TelemetryEvent[] = [];
  let bytes = 16;
  for (const ev of events) {
    if (batch.length >= MAX_BATCH_EVENTS_PER_POST) break;
    const est = JSON.stringify(ev).length + 2;
    if (batch.length > 0 && bytes + est > MAX_BATCH_PAYLOAD_BYTES) break;
    batch.push(ev);
    bytes += est;
  }
  return batch;
}

export async function flushTelemetryOutbox(
  isOffline: boolean
): Promise<{ flushedCount: number; remainingCount: number }> {
  const pending = loadTelemetryOutbox();
  if (isOffline || pending.length === 0) {
    return { flushedCount: 0, remainingCount: pending.length };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushedCount: 0, remainingCount: pending.length };
  }

  if (inFlightFlush) {
    flushFollowUpRequested = true;
    return inFlightFlush;
  }

  inFlightFlush = (async () => {
    let totalFlushed = 0;
    try {
      for (let pass = 0; pass < 20; pass += 1) {
        flushFollowUpRequested = false;
        const snapshot = loadTelemetryOutbox();
        if (snapshot.length === 0) {
          return { flushedCount: totalFlushed, remainingCount: 0 };
        }
        const batch = sliceSyncBatch(snapshot);
        if (batch.length === 0) {
          return { flushedCount: totalFlushed, remainingCount: snapshot.length };
        }
        const payload = JSON.stringify({ events: batch });
        const res = await fetch('/api/telemetry/sync', {
          method: 'POST',
          credentials: 'same-origin',
          keepalive: payload.length <= 60_000,
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (
          !res.ok ||
          res.redirected ||
          res.headers.get('x-goog-iap-generated-response') ||
          res.headers.get('x-offgridpwa-sw-cache') === 'offline-stub'
        ) {
          if (!res.ok || res.headers.get('x-goog-iap-generated-response')) {
            await inspectApiAuthFailure(res);
          }
          return { flushedCount: totalFlushed, remainingCount: loadTelemetryOutbox().length };
        }

        const data = (await res.json()) as { syncedEventIds?: string[]; accepted?: number };
        const ackedSet = new Set(Array.isArray(data.syncedEventIds) ? data.syncedEventIds : []);
        if (ackedSet.size === 0) {
          return { flushedCount: totalFlushed, remainingCount: loadTelemetryOutbox().length };
        }

        // Only remove events that haven't been updated locally while the flush was in-flight
        const sentById = new Map(batch.map((e) => [e.eventId, e]));
        const latest = loadTelemetryOutbox();
        const remaining = latest.filter((ev) => {
          if (!ackedSet.has(ev.eventId)) return true;
          const sent = sentById.get(ev.eventId);
          if (!sent) return true;
          return (
            sent.feedback !== ev.feedback ||
            sent.feedbackReason !== ev.feedbackReason ||
            sent.feedbackNote !== ev.feedbackNote
          );
        });
        await persistOutbox(remaining);
        totalFlushed += ackedSet.size;
        notifyTelemetryLiveUpdate({ broadcastCrossTab: true });

        // Re-check localStorage AFTER async OPFS mirror in case user clicked feedback while persistOutbox ran
        const latestAfterPersist = loadTelemetryOutbox();
        if (latestAfterPersist.length === 0 && !flushFollowUpRequested) {
          return { flushedCount: totalFlushed, remainingCount: 0 };
        }
      }
      return { flushedCount: totalFlushed, remainingCount: loadTelemetryOutbox().length };
    } catch {
      return { flushedCount: totalFlushed, remainingCount: loadTelemetryOutbox().length };
    } finally {
      inFlightFlush = null;
      if (flushFollowUpRequested) {
        flushFollowUpRequested = false;
        if (!isOffline && loadTelemetryOutbox().length > 0) {
          void flushTelemetryOutbox(false);
        }
      }
    }
  })();

  return inFlightFlush;
}

/**
 * Best-effort silent background upload on pagehide/tab close using fetch keepalive.
 */
export function flushTelemetryOnPageHide(isOffline: boolean): void {
  if (isOffline) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const snapshot = loadTelemetryOutbox();
  if (snapshot.length === 0) return;
  try {
    const smallBatch: TelemetryEvent[] = [];
    for (const ev of snapshot) {
      const candidate = JSON.stringify({ events: [...smallBatch, ev] });
      if (candidate.length > 58_000) break;
      smallBatch.push(ev);
    }
    if (smallBatch.length === 0) return;
    void fetch('/api/telemetry/sync', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: smallBatch }),
    }).catch(() => {});
  } catch {
    // Silent background best-effort
  }
}

export async function fetchAdminTelemetry(
  filters?: TelemetryQueryFilters
): Promise<TelemetryAnalyticsSummary | null> {
  try {
    const qs = new URLSearchParams();
    if (filters?.filter && filters.filter !== 'all') qs.set('filter', filters.filter);
    if (filters?.category && filters.category !== 'all') qs.set('category', filters.category);
    if (filters?.language && filters.language !== 'all') qs.set('language', filters.language);
    if (filters?.executionMode && filters.executionMode !== 'all') {
      qs.set('executionMode', filters.executionMode);
    }
    if (filters?.reviewStatus && filters.reviewStatus !== 'all') {
      qs.set('reviewStatus', filters.reviewStatus);
    }
    if (filters?.search && filters.search.trim()) qs.set('search', filters.search.trim());
    if (typeof filters?.limit === 'number') qs.set('limit', String(filters.limit));
    if (typeof filters?.offset === 'number' && filters.offset > 0) {
      qs.set('offset', String(filters.offset));
    }
    const queryStr = qs.toString();
    const url = queryStr ? `/api/admin/telemetry?${queryStr}` : '/api/admin/telemetry';
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok || res.redirected || res.headers.get('x-goog-iap-generated-response')) {
      if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
        await inspectApiAuthFailure(res);
      }
      return null;
    }
    return (await res.json()) as TelemetryAnalyticsSummary;
  } catch {
    return null;
  }
}

export async function updateAdminFeedbackReview(
  eventId: string,
  payload: { reviewStatus: FeedbackReviewStatus; reviewNote?: string }
): Promise<TelemetryEvent> {
  const res = await fetch(`/api/admin/telemetry/${encodeURIComponent(eventId)}/review`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
    await inspectApiAuthFailure(res);
    throw new Error('Your sign-in session expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(err.message || err.error || 'Could not save feedback review.');
  }
  const json = (await res.json()) as { event: TelemetryEvent };
  return json.event;
}

export async function resetAdminTelemetry(): Promise<TelemetryAnalyticsSummary | null> {
  const res = await fetch('/api/admin/telemetry', {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (!res.ok || res.redirected || res.headers.get('x-goog-iap-generated-response')) {
    if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
      await inspectApiAuthFailure(res);
      return null;
    }
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(err.message || err.error || 'Unable to clear usage log.');
  }
  return (await res.json()) as TelemetryAnalyticsSummary;
}
