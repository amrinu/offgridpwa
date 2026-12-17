import React from 'react';
import type { InstallEnv } from '../lib/installApp';

interface InstallGuideModalProps {
  open: boolean;
  appName: string;
  env: InstallEnv;
  onClose: () => void;
}

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({
  open,
  appName,
  env,
  onClose,
}) => {
  if (!open) return null;

  const instructions =
    env.manualMethod === 'ios-share'
      ? [
          'Tap the Share button at the bottom (or address bar) of Safari.',
          `Scroll down and tap "Add to Home Screen".`,
          `Confirm to launch ${appName} full-screen with offline support.`,
        ]
      : env.manualMethod === 'mac-dock'
        ? [
            'In Safari on macOS, open the File menu at the top of your screen.',
            'Click "Add to Dock...".',
            `Launch ${appName} directly from your Dock as a standalone desktop app.`,
          ]
        : [
            'Click the Install icon inside your browser address bar (right side) or open the browser menu (⋮).',
            `Choose "Install ${appName}" (or "Create Shortcut / Apps -> Install this site as an app").`,
            'Once installed, you get a clean full-screen window, quick shortcuts, and offline access.',
          ];

  return (
    <div
      id="install-guide-modal"
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-guide-title"
      onClick={onClose}
    >
      <div
        className="modal-sheet"
        style={{ maxWidth: '460px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2 id="install-guide-title">Install {appName} on Your Device</h2>
            <span className="setting-hint">
              Opens in a clean full-screen window and keeps your saved policy guides and offline
              assistant ready without internet.
            </span>
          </div>
          <button type="button" className="btn-secondary compact" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="modal-body">
          <ol style={{ margin: 0, paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.86rem' }}>
            {instructions.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
};
