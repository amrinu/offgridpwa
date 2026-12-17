import React, { useState } from 'react';
import type { InstallEnv } from '../lib/installApp';
import type { BrandingConfig } from '../types';
import { IconCheck, IconDownload } from './Icons';

interface PwaInstallGateModalProps {
  open: boolean;
  branding: BrandingConfig;
  canPrompt: boolean;
  env: InstallEnv;
  onTriggerInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  onContinueInBrowser: () => void;
}

export const PwaInstallGateModal: React.FC<PwaInstallGateModalProps> = ({
  open,
  branding,
  canPrompt,
  env,
  onTriggerInstall,
  onContinueInBrowser,
}) => {
  const [installing, setInstalling] = useState(false);
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);

  if (!open) return null;

  const logoSrc = branding.logoDataUrl || '/icons/icon.svg';

  const handleInstallClick = async () => {
    setInstalling(true);
    setInstallFeedback(null);
    try {
      const outcome = await onTriggerInstall();
      if (outcome === 'accepted') {
        onContinueInBrowser();
      } else if (outcome === 'dismissed') {
        setInstallFeedback('Install prompt dismissed. You can still install anytime from the sidebar.');
      } else {
        setInstallFeedback('Use your browser install button or menu below to add the app.');
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      id="pwa-install-onboarding-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-install-gate-title"
    >
      <div className="modal-sheet onboarding-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header onboarding-header">
          <div className="onboarding-brand-row">
            <img
              src={logoSrc}
              alt={`${branding.appName} icon`}
              className="onboarding-emblem"
              width={36}
              height={36}
            />
            <div>
              <h2 id="pwa-install-gate-title">
                Install {branding.appName} on Your Device
              </h2>
            </div>
          </div>
        </div>

        <div className="modal-body">
          <div className="onboarding-stack">
            <p className="onboarding-lead">
              Add <strong>{branding.appName}</strong> to your home screen or desktop for faster
              1-tap access, a cleaner full-screen view, and safer offline storage.
            </p>

            <div className="install-benefits-list">
              <div className="install-benefit-item">
                <IconCheck size={15} />
                <span>
                  <strong>Home Screen &amp; Desktop Icon:</strong> Open with one tap in the field —
                  no app store required.
                </span>
              </div>
              <div className="install-benefit-item">
                <IconCheck size={15} />
                <span>
                  <strong>Clean Full-Screen View:</strong> More space to read policy guides
                  without browser bars in the way.
                </span>
              </div>
              <div className="install-benefit-item">
                <IconCheck size={15} />
                <span>
                  <strong>Safer Offline Files:</strong> Helps keep your saved policy guides and
                  offline assistant ready on this device.
                </span>
              </div>
            </div>

            {!canPrompt && (
              <div className="onboarding-advisory-box" id="pwa-install-gate-steps">
                {env.platform === 'ios' ? (
                  <>
                    <strong>How to install on iPhone / iPad (Safari):</strong>
                    <ol className="install-steps-list">
                      <li>
                        Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                      </li>
                      <li>
                        Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
                      </li>
                    </ol>
                  </>
                ) : env.platform === 'android' ? (
                  <>
                    <strong>How to install on Android (Chrome):</strong>
                    <ol className="install-steps-list">
                      <li>
                        Tap the Chrome menu (<strong>⋮</strong>) at the top-right corner.
                      </li>
                      <li>
                        Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
                      </li>
                    </ol>
                  </>
                ) : (
                  <>
                    <strong>How to install on Desktop (Chrome / Edge):</strong>
                    <ol className="install-steps-list">
                      <li>
                        Click the <strong>Install app</strong> icon in the right side of the browser
                        address bar (or browser menu → <strong>Cast, save, and share</strong> →{' '}
                        <strong>Install page as app</strong>).
                      </li>
                      <li>
                        Click <strong>Install</strong> to pin {branding.appName} as a standalone
                        window.
                      </li>
                    </ol>
                  </>
                )}
              </div>
            )}

            {installFeedback && <div className="setting-hint">{installFeedback}</div>}

            <div className="onboarding-actions-col">
              {canPrompt && (
                <button
                  id="btn-install-gate-trigger"
                  type="button"
                  className="btn-primary onboarding-cta-lg"
                  disabled={installing}
                  onClick={() => void handleInstallClick()}
                >
                  <IconDownload size={16} />
                  <span>{installing ? 'Opening Install Prompt...' : 'Install App Now'}</span>
                </button>
              )}

              <button
                id="btn-install-gate-continue"
                type="button"
                className={canPrompt ? 'btn-secondary onboarding-cta-lg' : 'btn-primary onboarding-cta-lg'}
                onClick={onContinueInBrowser}
              >
                Continue in Browser
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
