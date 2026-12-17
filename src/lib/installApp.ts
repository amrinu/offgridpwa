import { useMemo, useSyncExternalStore } from 'react';

export type InstallPlatform = 'windows' | 'macos' | 'linux' | 'chromeos' | 'android' | 'ios' | 'other';
export type ManualInstallMethod = 'browser-menu' | 'ios-share' | 'mac-dock' | 'unsupported';

export interface InstallEnv {
  platform: InstallPlatform;
  manualMethod: ManualInstallMethod;
  isMobile: boolean;
}

export interface BeforeInstallPromptEventLike extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const INSTALLED_STORAGE_KEY = 'offgridpwa_pwa_installed_v1';

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const modes = ['standalone', 'window-controls-overlay', 'minimal-ui'];
    const nav = navigator as Navigator & { standalone?: boolean };
    return (
      modes.some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches) ||
      nav.standalone === true ||
      document.referrer.startsWith('android-app://')
    );
  } catch {
    return false;
  }
}

export function detectInstallEnv(): InstallEnv {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const maxTouch = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  const isIPad = /Macintosh/.test(ua) && maxTouch > 1;

  const platform: InstallPlatform =
    /iPhone|iPad|iPod/.test(ua) || isIPad
      ? 'ios'
      : /Android/.test(ua)
        ? 'android'
        : /CrOS/.test(ua)
          ? 'chromeos'
          : /Windows/.test(ua)
            ? 'windows'
            : /Macintosh|Mac OS X/.test(ua)
              ? 'macos'
              : /Linux/.test(ua)
                ? 'linux'
                : 'other';

  const isSafari = /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua);
  let manualMethod: ManualInstallMethod = 'browser-menu';
  if (platform === 'ios') manualMethod = 'ios-share';
  else if (platform === 'macos' && isSafari) manualMethod = 'mac-dock';
  else if (/Firefox\//.test(ua) && platform !== 'android') manualMethod = 'unsupported';

  return {
    platform,
    manualMethod,
    isMobile: platform === 'android' || platform === 'ios',
  };
}

interface InstallStoreState {
  promptEvent: BeforeInstallPromptEventLike | null;
  installed: boolean;
  standalone: boolean;
}

function readPersistedInstalled(): boolean {
  if (isStandaloneDisplay()) return true;
  try {
    return localStorage.getItem(INSTALLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writePersistedInstalled(val: boolean): void {
  try {
    if (val) localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
    else localStorage.removeItem(INSTALLED_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

const winRef =
  typeof window !== 'undefined'
    ? (window as Window & { __offgridpwaDeferredPrompt?: BeforeInstallPromptEventLike | null })
    : null;

let storeState: InstallStoreState = {
  promptEvent: winRef?.__offgridpwaDeferredPrompt || null,
  installed: readPersistedInstalled(),
  standalone: isStandaloneDisplay(),
};

const listeners = new Set<() => void>();
function updateStore(patch: Partial<InstallStoreState>): void {
  storeState = { ...storeState, ...patch };
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined' && winRef) {
  if (storeState.standalone) writePersistedInstalled(true);

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    const promptEv = e as BeforeInstallPromptEventLike;
    winRef.__offgridpwaDeferredPrompt = promptEv;
    writePersistedInstalled(false);
    updateStore({ promptEvent: promptEv, installed: false });
  });

  window.addEventListener('offgridpwa-install-prompt-ready', () => {
    if (winRef.__offgridpwaDeferredPrompt) {
      writePersistedInstalled(false);
      updateStore({ promptEvent: winRef.__offgridpwaDeferredPrompt, installed: false });
    }
  });

  window.addEventListener('appinstalled', () => {
    winRef.__offgridpwaDeferredPrompt = null;
    writePersistedInstalled(true);
    updateStore({ promptEvent: null, installed: true });
  });

  try {
    window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', () => {
      const standalone = isStandaloneDisplay();
      if (standalone) writePersistedInstalled(true);
      updateStore({ standalone, installed: standalone || storeState.installed });
    });
  } catch {
    // Ignore
  }
}

export async function promptNativeInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = storeState.promptEvent;
  if (!ev || typeof ev.prompt !== 'function') return 'unavailable';
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    const accepted = choice?.outcome === 'accepted';
    if (accepted) writePersistedInstalled(true);
    if (winRef) winRef.__offgridpwaDeferredPrompt = null;
    updateStore({ promptEvent: null, installed: accepted || storeState.installed });
    return accepted ? 'accepted' : 'dismissed';
  } catch {
    return 'unavailable';
  }
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function useInstallApp() {
  const s = useSyncExternalStore(
    subscribe,
    () => storeState,
    () => storeState
  );
  const env = useMemo(() => detectInstallEnv(), []);
  const isInstalled = s.installed || s.standalone;
  return {
    env,
    canPrompt: Boolean(s.promptEvent),
    canInstall: !isInstalled && (Boolean(s.promptEvent) || env.manualMethod !== 'unsupported'),
    isStandalone: s.standalone,
    isInstalled,
    install: promptNativeInstall,
  };
}
