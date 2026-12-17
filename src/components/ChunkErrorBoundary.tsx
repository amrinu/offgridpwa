import React, { type ErrorInfo, type ReactNode } from 'react';

interface ChunkErrorBoundaryProps {
  children: ReactNode;
}

interface ChunkErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  offline: boolean;
}

const CHUNK_SIGNATURES = [
  'failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'importing a module script failed',
  'unable to preload css',
  'chunkloaderror',
  'loading chunk',
];

function isChunkLoadFailure(error: unknown): boolean {
  const msg = String((error as Error)?.message ?? '').toLowerCase();
  return CHUNK_SIGNATURES.some((sig) => msg.includes(sig));
}

export class ChunkErrorBoundary extends React.Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  override state: ChunkErrorBoundaryState = {
    hasError: false,
    isChunkError: false,
    offline: false,
  };

  static getDerivedStateFromError(error: Error): ChunkErrorBoundaryState {
    const isChunkError = isChunkLoadFailure(error);
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return { hasError: true, isChunkError, offline };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    const isChunk = isChunkLoadFailure(error);
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isChunk && !isOffline && typeof sessionStorage !== 'undefined') {
      const countKey = 'offgridpwa_chunk_reload_count';
      const tsKey = 'offgridpwa_chunk_reload_ts';
      const count = Number(sessionStorage.getItem(countKey) || '0');
      const lastTs = Number(sessionStorage.getItem(tsKey) || '0');
      if (count < 1 && Date.now() - lastTs > 15_000) {
        sessionStorage.setItem(countKey, String(count + 1));
        sessionStorage.setItem(tsKey, String(Date.now()));
        window.location.reload();
      }
    }
  }

  private handleReload = (): void => {
    try {
      sessionStorage.removeItem('offgridpwa_chunk_reload_count');
    } catch {
      // Ignore
    }
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="chunk-error-screen" role="alert">
        <div className="chunk-error-card">
          <h2>
            {this.state.isChunkError
              ? this.state.offline
                ? 'Module Not Yet Cached Offline'
                : 'Application Updated in Background'
              : 'Something Went Wrong'}
          </h2>
          <p>
            {this.state.isChunkError && this.state.offline
              ? 'This view was not cached before going off-grid. Reconnect briefly to finish loading.'
              : 'A newer version of the application shell is ready. Reload to continue cleanly without losing your cached AI model or chat history.'}
          </p>
          <div className="chunk-error-actions">
            <button type="button" className="btn-primary" onClick={this.handleReload}>
              Reload Application
            </button>
          </div>
        </div>
      </div>
    );
  }
}
