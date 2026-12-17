import React, { useEffect } from 'react';

export interface PwaPopupNotice {
  kind: 'system' | 'kb' | 'branding' | 'vault';
  badge: string;
  title: string;
  summary: string;
  highlights: string[];
  systemKey: string;
  kbRevision: number;
  brandingRevision: number;
}

interface PwaUpdatePopupProps {
  open: boolean;
  notice: PwaPopupNotice | null;
  onApply: () => void;
  onDismissLater: () => void;
  onOpenFullChangelog: () => void;
}

export const PwaUpdatePopup: React.FC<PwaUpdatePopupProps> = ({
  open,
  notice,
  onApply,
  onDismissLater,
  onOpenFullChangelog,
}) => {
  useEffect(() => {
    if (!open || !notice) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismissLater();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, notice, onDismissLater]);

  if (!open || !notice) return null;

  const isSystemReload = notice.kind === 'system';

  return (
    <div
      id="pwa-update-popup"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-popup-title"
      onClick={onDismissLater}
    >
      <div
        className="modal-sheet"
        style={{ maxWidth: '520px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div>
              <span
                id="pwa-popup-badge"
                className={`status-chip ${isSystemReload ? 'busy' : 'ready'}`}
              >
                {notice.badge}
              </span>
            </div>
            <h2 id="pwa-popup-title" style={{ fontSize: '1.08rem', lineHeight: 1.3 }}>
              {notice.title}
            </h2>
          </div>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <p className="vault-desc" style={{ fontSize: '0.86rem', color: 'var(--ink-primary)' }}>
            {notice.summary}
          </p>

          {notice.highlights.length > 0 && (
            <div className="vault-section" style={{ gap: '6px' }}>
              <div className="setting-label">What&apos;s Included in This Update</div>
              <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.81rem', lineHeight: 1.5 }}>
                {notice.highlights.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="admin-toast">
            <span>
              ✓ Your saved offline assistant and policy guides stay safely on this device
            </span>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
              paddingTop: '4px',
            }}
          >
            <button
              id="btn-popup-view-details"
              type="button"
              className="btn-secondary compact"
              onClick={onOpenFullChangelog}
            >
              View Update Details
            </button>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                id="btn-dismiss-pwa-update"
                type="button"
                className="btn-secondary"
                onClick={onDismissLater}
              >
                Later
              </button>
              <button
                id="btn-apply-pwa-update"
                type="button"
                className="btn-primary"
                onClick={onApply}
              >
                {isSystemReload ? 'Update & Reload' : 'Apply Update'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
