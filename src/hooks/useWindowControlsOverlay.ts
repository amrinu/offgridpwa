import { useSyncExternalStore } from 'react';

export interface WindowControlsOverlayState {
  isSupported: boolean;
  isOverlayVisible: boolean;
  leftInset: number;
  rightInset: number;
  titlebarHeight: number;
}

const EMPTY_WCO: WindowControlsOverlayState = {
  isSupported: false,
  isOverlayVisible: false,
  leftInset: 0,
  rightInset: 0,
  titlebarHeight: 0,
};

function clampRightInset(rawRight: number, leftInset: number, viewportWidth: number): number {
  const safeRaw = Math.max(0, Math.ceil(rawRight));
  const maxAllowed = leftInset > 0 ? 512 : 640;
  const bounded =
    viewportWidth > leftInset + 220
      ? Math.min(maxAllowed, Math.max(0, Math.floor(viewportWidth - leftInset - 220)))
      : maxAllowed;
  return Math.min(safeRaw, bounded);
}

function readWcoState(): WindowControlsOverlayState {
  if (typeof window === 'undefined') return EMPTY_WCO;
  const nav = navigator as Navigator & {
    windowControlsOverlay?: {
      visible?: boolean;
      getTitlebarAreaRect?: () => DOMRect;
      addEventListener?: (type: string, cb: () => void) => void;
    };
  };
  const wco = nav.windowControlsOverlay;
  const isSupported = Boolean(wco);
  let visible = Boolean(wco?.visible);
  try {
    visible =
      visible || window.matchMedia('(display-mode: window-controls-overlay)').matches;
  } catch {
    // Ignore unsupported query
  }
  if (!visible || typeof wco?.getTitlebarAreaRect !== 'function') {
    return { ...EMPTY_WCO, isSupported, isOverlayVisible: false };
  }
  try {
    const rect = wco.getTitlebarAreaRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      const leftInset = Math.max(0, Math.ceil(rect.x));
      const viewportRight = Math.max(
        window.innerWidth || 0,
        document.documentElement?.clientWidth || 0
      );
      const rawRight = Math.max(0, Math.ceil(viewportRight - (rect.x + rect.width)));
      const rightInset = clampRightInset(rawRight, leftInset, viewportRight);
      return {
        isSupported,
        isOverlayVisible: true,
        leftInset,
        rightInset,
        titlebarHeight: Math.ceil(rect.height),
      };
    }
  } catch {
    // Ignore invalid rect
  }
  return { ...EMPTY_WCO, isSupported, isOverlayVisible: false };
}

let currentState: WindowControlsOverlayState = readWcoState();
const listeners = new Set<() => void>();
let settleTimers: number[] = [];

function publishWco(): void {
  const next = readWcoState();
  const unchanged =
    next.isOverlayVisible === currentState.isOverlayVisible &&
    next.leftInset === currentState.leftInset &&
    next.rightInset === currentState.rightInset &&
    next.titlebarHeight === currentState.titlebarHeight;
  currentState = next;

  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (root) {
    if (currentState.isOverlayVisible && currentState.titlebarHeight > 0) {
      root.dataset.wco = 'on';
      root.style.setProperty('--wco-x', `${currentState.leftInset}px`);
      root.style.setProperty('--wco-right', `${currentState.rightInset}px`);
      root.style.setProperty('--wco-h', `${currentState.titlebarHeight}px`);
    } else if (!unchanged) {
      delete root.dataset.wco;
      root.style.removeProperty('--wco-x');
      root.style.removeProperty('--wco-right');
      root.style.removeProperty('--wco-h');
    }
  }

  if (!unchanged) {
    listeners.forEach((cb) => cb());
  }
}

function publishWithSettle(): void {
  publishWco();
  if (typeof window === 'undefined') return;
  for (const t of settleTimers) window.clearTimeout(t);
  settleTimers = [150, 600, 1800, 4800].map((ms) => window.setTimeout(publishWco, ms));
}

if (typeof window !== 'undefined') {
  const nav = navigator as Navigator & {
    windowControlsOverlay?: { addEventListener?: (t: string, cb: () => void) => void };
  };
  nav.windowControlsOverlay?.addEventListener?.('geometrychange', publishWithSettle);
  window.addEventListener('resize', publishWco);
  window.addEventListener('focus', publishWco);
  try {
    window
      .matchMedia('(display-mode: window-controls-overlay)')
      .addEventListener('change', publishWithSettle);
  } catch {
    // Ignore
  }
  publishWco();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useWindowControlsOverlay(): WindowControlsOverlayState {
  return useSyncExternalStore(
    subscribe,
    () => currentState,
    () => EMPTY_WCO
  );
}
