/**
 * Client-side Sign-In session controller, OIDC/OAuth + optional Cloud IAP seamless bridge,
 * cross-tab BroadcastChannel sync, and verified Offline PWA Field Continuity cache.
 */
import type { AuthProviderKind, AuthUserProfile } from '../types';

export const AUTH_AVATAR_PATH = '/api/auth/avatar';

export interface AuthPublicConfig {
  readonly signInRequired: true;
  readonly oauthConfigured: boolean;
  readonly providerName?: string;
  readonly isGoogleProvider?: boolean;
  readonly iapActive: boolean;
  readonly signin: 'auto' | 'page';
  readonly allowedDomains: readonly string[];
  readonly publicUrl: string;
  readonly sessionTtlHours: number;
}

export interface AuthSessionResponse {
  readonly signedIn: boolean;
  readonly authProvider?: AuthProviderKind;
  readonly oauthConfigured?: boolean;
  readonly iapActive?: boolean;
  readonly user?: AuthUserProfile;
  readonly expiresAt?: number;
  readonly csrfToken?: string;
  readonly reason?: string;
  readonly iapEmail?: string;
  readonly iapDomain?: string;
  readonly offlineCached?: boolean;
}

export type AuthChannelEvent =
  | { readonly type: 'signout'; readonly at: number }
  | { readonly type: 'renewed'; readonly at: number };

export interface ConsumedAuthQueryParams {
  readonly authError: string | null;
  readonly silentFailed: string | null;
  readonly signedOut: boolean;
  readonly renewStatus: 'ok' | 'failed' | null;
  readonly cleanReturnPath: string;
}

interface CachedOfflineAuthRecord {
  readonly v: 1;
  readonly user: AuthUserProfile;
  readonly verifiedAt: number;
  readonly offlineValidUntil: number;
  readonly oauthConfigured: boolean;
  readonly iapActive: boolean;
}

const AUTH_CHANNEL_NAME = 'offgridpwa-auth-channel';
const SILENT_ATTEMPT_KEY = 'offgridpwa_auth_silent_attempt_at';
const SILENT_COOLDOWN_MS = 15_000;
export const OFFLINE_AUTH_PROFILE_KEY = 'offgridpwa_auth_profile_v1';
const OFFLINE_CONTINUITY_MAX_MS = 14 * 24 * 60 * 60 * 1000; // 14-day field deployment continuity
const MAX_OFFLINE_AVATAR_DATA_URL_CHARS = 65_536;

const APP_AUTH_401_ERRORS = new Set([
  'unauthenticated',
  'renewal_required',
  'iap_identity_mismatch',
  'invalid_cookie',
  'expired',
]);

let activeConfig: AuthPublicConfig | null = null;
let activeSession: AuthSessionResponse | null = null;
let activeSignOutFn: (() => Promise<void>) | null = null;
const snapshotListeners = new Set<() => void>();
const expiryListeners = new Set<(kind: 'iap' | 'session') => void>();

function notifySnapshotListeners(): void {
  for (const fn of snapshotListeners) {
    try {
      fn();
    } catch {
      // Ignore listener errors
    }
  }
}

export function getAuthSnapshot(): {
  config: AuthPublicConfig | null;
  session: AuthSessionResponse | null;
} {
  return { config: activeConfig, session: activeSession };
}

export function setAuthSnapshot(
  config: AuthPublicConfig | null,
  session: AuthSessionResponse | null
): void {
  activeConfig = config;
  activeSession = session;
  notifySnapshotListeners();
}

export function subscribeAuthSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function registerSignOutHandler(fn: (() => Promise<void>) | null): void {
  activeSignOutFn = fn;
}

export async function triggerSignOut(): Promise<void> {
  if (activeSignOutFn) {
    await activeSignOutFn();
  }
}

export function notifyAuthHttpExpired(kind: 'iap' | 'session'): void {
  for (const fn of expiryListeners) {
    try {
      fn(kind);
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeAuthHttpExpired(listener: (kind: 'iap' | 'session') => void): () => void {
  expiryListeners.add(listener);
  return () => {
    expiryListeners.delete(listener);
  };
}

/**
 * Distinguishes a Cloud IAP edge/gate 401/redirect from an application-level OAuth 401.
 */
export function isCloudIapExpiredResponse(
  res: {
    readonly status: number;
    readonly redirected?: boolean;
    readonly headers: { get(name: string): string | null };
  },
  parsedErrorCode?: string | null
): boolean {
  const iapHeader = res.headers.get('x-goog-iap-generated-response');
  if (iapHeader && iapHeader.toLowerCase() === 'true') return true;
  if (res.status !== 401) return false;
  if (parsedErrorCode) {
    if (APP_AUTH_401_ERRORS.has(parsedErrorCode)) return false;
    if (/iap/i.test(parsedErrorCode)) return true;
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) return true;
  return !parsedErrorCode;
}

/**
 * Inspects a failed API response and notifies `<AuthGate>` when either Cloud IAP or the OAuth
 * session has expired mid-session (triggering non-destructive refresh modals).
 */
export async function inspectApiAuthFailure(res: Response): Promise<'iap' | 'session' | null> {
  if (res.headers.get('x-goog-iap-generated-response')?.toLowerCase() === 'true') {
    notifyAuthHttpExpired('iap');
    return 'iap';
  }
  if (res.status !== 401) return null;
  let errorCode: string | null = null;
  try {
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
      const cloned = res.clone();
      const parsed = (await cloned.json()) as { error?: unknown };
      if (typeof parsed?.error === 'string') {
        errorCode = parsed.error;
      }
    }
  } catch {
    errorCode = null;
  }
  if (isCloudIapExpiredResponse(res, errorCode)) {
    notifyAuthHttpExpired('iap');
    return 'iap';
  }
  if (errorCode && APP_AUTH_401_ERRORS.has(errorCode)) {
    notifyAuthHttpExpired('session');
    return 'session';
  }
  return null;
}

/**
 * Builds the same-origin avatar URL purely from the server's opaque hex photo token.
 */
export function withAvatarUrl(data: AuthSessionResponse): AuthSessionResponse {
  const rawUser = data.user as (AuthUserProfile & { photo?: unknown }) | undefined;
  const token = rawUser?.photo;
  if (!rawUser || typeof token !== 'string' || !/^[a-f0-9]{8,32}$/.test(token)) {
    return data;
  }
  const { photo: _omit, ...rest } = rawUser;
  return {
    ...data,
    user: {
      ...rest,
      avatarUrl: `${AUTH_AVATAR_PATH}?v=${token}`,
    },
  };
}

export type FetchAuthConfigResult =
  | { readonly ok: true; readonly config: AuthPublicConfig }
  | { readonly ok: false; readonly kind: 'iap_expired' | 'offline' | 'error' };

export async function fetchAuthConfig(): Promise<FetchAuthConfigResult> {
  try {
    const res = await fetch('/api/auth/config', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (
      res.status === 401 ||
      res.status === 403 ||
      res.headers.get('x-goog-iap-generated-response')?.toLowerCase() === 'true'
    ) {
      return { ok: false, kind: 'iap_expired' };
    }
    if (!res.ok) return { ok: false, kind: 'error' };
    const data = (await res.json()) as AuthPublicConfig;
    if (!data || data.signInRequired !== true) return { ok: false, kind: 'error' };
    return { ok: true, config: data };
  } catch {
    return { ok: false, kind: 'offline' };
  }
}

export type FetchAuthSessionResult =
  | { readonly ok: true; readonly session: AuthSessionResponse }
  | { readonly ok: false; readonly kind: 'iap_expired' | 'offline' | 'error' };

export async function fetchAuthSession(): Promise<FetchAuthSessionResult> {
  try {
    const res = await fetch('/api/auth/session', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (
      res.status === 401 ||
      res.status === 403 ||
      res.headers.get('x-goog-iap-generated-response')?.toLowerCase() === 'true'
    ) {
      return { ok: false, kind: 'iap_expired' };
    }
    if (!res.ok) return { ok: false, kind: 'error' };
    const data = (await res.json()) as AuthSessionResponse;
    return { ok: true, session: withAvatarUrl(data) };
  } catch {
    return { ok: false, kind: 'offline' };
  }
}

export function buildSignInUrl(opts?: {
  returnPath?: string;
  silent?: boolean;
  mode?: 'page' | 'tab';
}): string {
  const params = new URLSearchParams();
  const ret =
    opts?.returnPath ??
    (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
  if (ret && ret !== '/' && ret.startsWith('/') && !ret.startsWith('//') && !ret.startsWith('/api/')) {
    params.set('return', ret);
  }
  if (opts?.mode === 'tab') params.set('mode', 'tab');
  if (opts?.silent) params.set('silent', '1');
  const qs = params.toString();
  return qs ? `/api/auth/start?${qs}` : '/api/auth/start';
}

export function consumeAuthQueryParams(): ConsumedAuthQueryParams {
  if (typeof window === 'undefined') {
    return {
      authError: null,
      silentFailed: null,
      signedOut: false,
      renewStatus: null,
      cleanReturnPath: '/',
    };
  }
  const url = new URL(window.location.href);
  const authError = url.searchParams.get('auth_error');
  const silentFailed = url.searchParams.get('auth_silent_failed');
  const signedOut = url.searchParams.get('signed_out') === '1';
  const rawRenew = url.searchParams.get('auth_renew');
  const renewStatus: 'ok' | 'failed' | null =
    rawRenew === 'ok' ? 'ok' : rawRenew === 'failed' ? 'failed' : null;

  let mutated = false;
  for (const key of ['auth_error', 'auth_silent_failed', 'signed_out', 'auth_renew']) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      mutated = true;
    }
  }
  const cleanSearch = url.searchParams.toString();
  const cleanReturnPath = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}` || '/';
  if (mutated) {
    try {
      window.history.replaceState(null, '', cleanReturnPath);
    } catch {
      // Ignore history errors
    }
  }
  return {
    authError,
    silentFailed,
    signedOut,
    renewStatus,
    cleanReturnPath,
  };
}

export function broadcastAuthEvent(event: AuthChannelEvent): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(AUTH_CHANNEL_NAME);
    ch.postMessage(event);
    ch.close();
  } catch {
    // Ignore
  }
}

export function subscribeAuthEvents(handler: (event: AuthChannelEvent) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(AUTH_CHANNEL_NAME);
    ch.onmessage = (ev) => {
      const data = ev.data as AuthChannelEvent | null;
      if (data && (data.type === 'signout' || data.type === 'renewed')) {
        handler(data);
      }
    };
  } catch {
    return () => {};
  }
  return () => {
    try {
      ch?.close();
    } catch {
      // Ignore
    }
  };
}

export function saveVerifiedOfflineProfile(params: {
  user: AuthUserProfile;
  oauthConfigured: boolean;
  iapActive: boolean;
}): void {
  try {
    const existing = loadVerifiedOfflineProfile();
    const avatarDataUrl =
      params.user.avatarDataUrl ||
      (existing &&
      existing.user.email === params.user.email &&
      existing.user.avatarUrl === params.user.avatarUrl
        ? existing.user.avatarDataUrl
        : undefined);
    const now = Date.now();
    const record: CachedOfflineAuthRecord = {
      v: 1,
      user: {
        ...params.user,
        ...(avatarDataUrl ? { avatarDataUrl } : {}),
      },
      verifiedAt: now,
      offlineValidUntil: now + OFFLINE_CONTINUITY_MAX_MS,
      oauthConfigured: params.oauthConfigured,
      iapActive: params.iapActive,
    };
    localStorage.setItem(OFFLINE_AUTH_PROFILE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadVerifiedOfflineProfile(): CachedOfflineAuthRecord | null {
  try {
    const raw = localStorage.getItem(OFFLINE_AUTH_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedOfflineAuthRecord>;
    if (
      !parsed ||
      parsed.v !== 1 ||
      !parsed.user ||
      typeof parsed.user.email !== 'string' ||
      !parsed.user.email.includes('@') ||
      typeof parsed.user.name !== 'string' ||
      !parsed.user.name ||
      typeof parsed.offlineValidUntil !== 'number' ||
      parsed.offlineValidUntil <= Date.now()
    ) {
      return null;
    }
    return parsed as CachedOfflineAuthRecord;
  } catch {
    return null;
  }
}

export function clearVerifiedOfflineProfile(): void {
  try {
    localStorage.removeItem(OFFLINE_AUTH_PROFILE_KEY);
    localStorage.removeItem('offgridpwa_admin_state_v1');
  } catch {
    // Ignore
  }
}

/**
 * Best-effort caches the same-origin profile photo as a compact data URL (<= 64 KB)
 * so authenticated field teams retain their profile avatar during 100% offline operation.
 */
export async function cacheAvatarDataUrlForOffline(user: AuthUserProfile): Promise<void> {
  if (!user.avatarUrl || !user.avatarUrl.startsWith(`${AUTH_AVATAR_PATH}?v=`)) return;
  try {
    const existing = loadVerifiedOfflineProfile();
    if (
      existing &&
      existing.user.email === user.email &&
      existing.user.avatarUrl === user.avatarUrl &&
      existing.user.avatarDataUrl
    ) {
      return;
    }
    const res = await fetch(user.avatarUrl, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!res.ok) return;
    const blob = await res.blob();
    if (blob.size > 48 * 1024 || !blob.type.startsWith('image/')) return;
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    if (!dataUrl || dataUrl.length > MAX_OFFLINE_AVATAR_DATA_URL_CHARS) return;
    const latest = loadVerifiedOfflineProfile();
    if (!latest || latest.user.email !== user.email) return;
    saveVerifiedOfflineProfile({
      user: { ...latest.user, avatarDataUrl: dataUrl },
      oauthConfigured: latest.oauthConfigured,
      iapActive: latest.iapActive,
    });
    const snap = getAuthSnapshot();
    if (snap.session?.signedIn && snap.session.user?.email === user.email) {
      setAuthSnapshot(snap.config, {
        ...snap.session,
        user: { ...snap.session.user, avatarDataUrl: dataUrl },
      });
    }
  } catch {
    // Non-fatal; initials fallback stays crisp offline
  }
}

export async function clearSwAuthCaches(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return;
    const controller = navigator.serviceWorker.controller;
    if (typeof MessageChannel === 'function') {
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(resolve, 500);
        channel.port1.onmessage = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          controller.postMessage({ type: 'CLEAR_AUTH_CACHES' }, [channel.port2]);
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    } else {
      controller.postMessage({ type: 'CLEAR_AUTH_CACHES' });
    }
  } catch {
    // Ignore
  }
}

export async function signOutAuth(csrfToken?: string): Promise<boolean> {
  clearVerifiedOfflineProfile();
  clearSilentAutoSignInMark();
  await clearSwAuthCaches();
  try {
    const res = await fetch('/api/auth/logout', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-OffgridPWA-CSRF': csrfToken } : {}),
      },
      body: '{}',
    });
    broadcastAuthEvent({ type: 'signout', at: Date.now() });
    return res.ok;
  } catch {
    broadcastAuthEvent({ type: 'signout', at: Date.now() });
    return false;
  }
}

export function canAttemptSilentAutoSignIn(): boolean {
  try {
    const raw = sessionStorage.getItem(SILENT_ATTEMPT_KEY);
    if (!raw) return true;
    const prev = Number(raw);
    return !Number.isFinite(prev) || Date.now() - prev > SILENT_COOLDOWN_MS;
  } catch {
    return true;
  }
}

export function markSilentAutoSignInAttempt(): void {
  try {
    sessionStorage.setItem(SILENT_ATTEMPT_KEY, String(Date.now()));
  } catch {
    // Ignore
  }
}

export function clearSilentAutoSignInMark(): void {
  try {
    sessionStorage.removeItem(SILENT_ATTEMPT_KEY);
  } catch {
    // Ignore
  }
}

export function getUserInitials(nameOrEmail: string): string {
  const clean = (nameOrEmail || '').trim();
  if (!clean) return 'U';
  const base = clean.includes('@') ? clean.split('@')[0]! : clean;
  const parts = base
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
  }
  return base.slice(0, 2).toUpperCase();
}
