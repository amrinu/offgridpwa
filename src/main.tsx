import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/app.css';
import './styles/admin.css';
import { App } from './App';
import { AuthGate } from './components/AuthGate';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import { initNativePwaServiceWorker } from './storage/pwaUpdater';

initNativePwaServiceWorker();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ChunkErrorBoundary>
      <AuthGate>
        <App />
      </AuthGate>
    </ChunkErrorBoundary>
  </React.StrictMode>
);
