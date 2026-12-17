/**
 * Signed-in Account avatar button & portaled popover (`AccountMenu.tsx`).
 *
 * Renders in `.stage-topbar` (Chat) and `.admin-stage-topbar` (/admin) with WCO-aware sizing
 * and zero horizontal overflow down to 360px mobile viewports.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AUTH_AVATAR_PATH,
  getAuthSnapshot,
  getUserInitials,
  subscribeAuthSnapshot,
  triggerSignOut,
} from '../auth/session';
import type { AuthUserProfile } from '../types';
import { IconLogOut, IconShield, IconWifiOff } from './Icons';

export const AccountAvatar: React.FC<{
  readonly user: Pick<AuthUserProfile, 'name' | 'email' | 'avatarUrl' | 'avatarDataUrl'>;
  readonly size?: 'sm' | 'lg';
}> = ({ user, size = 'sm' }) => {
  const safeRemoteUrl = user.avatarUrl?.startsWith(`${AUTH_AVATAR_PATH}?v=`)
    ? user.avatarUrl
    : null;
  const safeDataUrl = user.avatarDataUrl?.startsWith('data:image/')
    ? user.avatarDataUrl
    : null;
  const [remoteFailed, setRemoteFailed] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const preferredSrc =
    safeRemoteUrl && remoteFailed !== safeRemoteUrl ? safeRemoteUrl : safeDataUrl;
  const isDataFallback = preferredSrc !== null && preferredSrc === safeDataUrl;
  const isPhotoLoaded = preferredSrc !== null && loadedSrc === preferredSrc;

  // Settle synchronously if image is already decoded in browser memory cache (avoids popover fade-in bleed)
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (preferredSrc && img && img.complete && img.naturalWidth > 0) {
      setLoadedSrc(preferredSrc);
    }
  }, [preferredSrc]);

  return (
    <span
      data-testid="account-avatar"
      data-avatar={preferredSrc ? 'photo' : 'initials'}
      className={`account-avatar ${size} ${isPhotoLoaded ? 'photo-loaded' : ''}`}
    >
      <span className="account-avatar-initials" aria-hidden="true">
        {getUserInitials(user.name || user.email)}
      </span>
      {preferredSrc && (
        <img
          ref={imgRef}
          src={preferredSrc}
          alt=""
          draggable={false}
          decoding="async"
          onLoad={() => setLoadedSrc(preferredSrc)}
          onError={() => {
            if (!isDataFallback && safeRemoteUrl) {
              setRemoteFailed(safeRemoteUrl);
            }
          }}
          className={`account-avatar-img ${isPhotoLoaded ? 'loaded' : ''}`}
        />
      )}
    </span>
  );
};

export const AccountMenu: React.FC<{
  readonly idSuffix?: string;
  readonly offline?: boolean;
}> = ({ idSuffix = '', offline = false }) => {
  const [snapshot, setSnapshot] = useState(() => getAuthSnapshot());
  const [isOpen, setIsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSnapshot(getAuthSnapshot());
    return subscribeAuthSnapshot(() => setSnapshot(getAuthSnapshot()));
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const syncPos = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = window.innerWidth || 1280;
      setMenuPos({
        top: Math.round(rect.bottom + 8),
        right: Math.max(10, Math.round(vw - rect.right)),
      });
    };
    syncPos();
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setIsOpen(false);
      buttonRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', syncPos);
    window.addEventListener('scroll', syncPos, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', syncPos);
      window.removeEventListener('scroll', syncPos, true);
    };
  }, [isOpen]);

  const hasMenuPos = Boolean(menuPos);
  useEffect(() => {
    if (isOpen && hasMenuPos) {
      panelRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen, hasMenuPos]);

  const user = snapshot.session?.signedIn ? snapshot.session.user : undefined;
  if (!user) return null;

  const isOfflineProfile = Boolean(offline || snapshot.session?.offlineCached);
  const iapActive = Boolean(snapshot.config?.iapActive || snapshot.session?.iapActive);
  const providerLabel = isOfflineProfile
    ? 'Signed in (offline)'
    : user.authProvider === 'google-oauth' && iapActive
      ? 'Google Account · Verified'
      : user.authProvider === 'google-oauth'
        ? 'Google Account'
        : user.authProvider === 'oidc'
          ? `${snapshot.config?.providerName || 'SSO'} · Verified`
          : user.authProvider === 'cloud-iap'
            ? 'Verified Enterprise Session'
            : 'Local preview session';

  const label = `${user.name || user.email} (${user.email})`;
  const btnId = idSuffix ? `btn-header-account-${idSuffix}` : 'btn-header-account';

  return (
    <div className="account-menu-wrap">
      <button
        ref={buttonRef}
        id={btnId}
        data-testid="btn-header-account"
        type="button"
        className="account-avatar-btn"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={label}
        aria-label={`Account: ${label}`}
      >
        <AccountAvatar user={user} size="sm" />
      </button>

      {isOpen &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            tabIndex={-1}
            aria-label="Account"
            data-testid="account-menu-popover"
            className="account-menu-popover"
            style={{
              top: `${menuPos.top}px`,
              right: `${menuPos.right}px`,
            }}
          >
            <div className="account-popover-header">
              <AccountAvatar user={user} size="lg" />
              <div className="account-popover-identity">
                <div data-testid="account-menu-name" className="account-popover-name">
                  {user.name || user.email}
                </div>
                <div data-testid="account-menu-email" className="account-popover-email">
                  {user.email}
                </div>
                <div
                  data-testid="account-menu-status"
                  className={`account-popover-badge ${isOfflineProfile ? 'offline' : ''}`}
                >
                  {isOfflineProfile ? <IconWifiOff size={11} /> : <IconShield size={11} />}
                  <span>{providerLabel}</span>
                </div>
              </div>
            </div>

            <div className="account-popover-footer">
              <button
                id="btn-account-signout"
                data-testid="btn-account-signout"
                type="button"
                className="account-signout-btn"
                disabled={isSigningOut}
                onClick={() => {
                  setIsSigningOut(true);
                  void triggerSignOut();
                }}
              >
                <IconLogOut size={15} />
                <span>{isSigningOut ? 'Signing out…' : 'Sign out'}</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
