import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getCategoryShortLabel } from '../data/knowledgePack';
import {
  fetchAdminTelemetry,
  resetAdminTelemetry,
  subscribeTelemetryLiveUpdates,
  updateAdminFeedbackReview,
} from '../storage/telemetryStore';
import type {
  AdminRole,
  FeedbackReviewStatus,
  TelemetryAnalyticsSummary,
  TelemetryEvent,
  TopicCategory,
  TopicCategoryId,
} from '../types';
import {
  IconCheck,
  IconClose,
  IconCopy,
  IconDownload,
  IconEye,
  IconRefresh,
  IconSearch,
  IconThumbDown,
  IconThumbUp,
  IconTrash,
} from './Icons';
import { MarkdownView } from './MarkdownView';

interface AdminAnalyticsTabProps {
  currentRole: AdminRole;
  categories: TopicCategory[];
  effectiveOffline?: boolean;
  pendingLocalOutboxCount: number;
  onSyncLocalOutbox: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type QuickFilterMode = 'all' | 'flagged' | 'helpful' | 'offline' | 'error';

const PAGE_SIZE = 50;
const LIVE_POLL_INTERVAL_MS = 5_000;

const REVIEW_STATUS_LABELS: Record<FeedbackReviewStatus, string> = {
  open: 'Open',
  in_review: 'In Review',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
};

export function escapeCsvCell(val: unknown): string {
  let s = String(val ?? '');
  // Guard spreadsheets against CSV formula injection (including leading whitespace/tab/pipe tricks)
  if (/^(?:[\s\t\r\n]*[=+\-@|])/.test(s) || /^[\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadFile(fileName: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stripMarkdownPreview(md: string | undefined, maxLen = 170): string {
  if (!md) return '';
  const plain = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen).trimEnd()}…`;
}

function formatLatency(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatModeLabel(mode: TelemetryEvent['executionMode']): string {
  if (mode === 'cloud-hybrid') return 'Online';
  if (mode === 'auto-failover') return 'Offline (fallback)';
  return 'Offline';
}

function formatIntentLabel(intent: TelemetryEvent['intentTier']): string {
  if (intent === 'out-of-scope') return 'Off-topic';
  if (intent === 'smalltalk') return 'Greeting';
  return 'Policy Question';
}

function shortModelLabel(label: string): string {
  return label
    .replace(/^(?:Vertex AI|Gemini API|Cloud AI)\s*·\s*/i, '')
    .replace(/\(On-Device.*?\)/i, '')
    .trim();
}

export const AdminAnalyticsTab: React.FC<AdminAnalyticsTabProps> = ({
  currentRole,
  categories,
  effectiveOffline = false,
  pendingLocalOutboxCount,
  onSyncLocalOutbox,
  onNotify,
}) => {
  const canReviewFeedback = currentRole === 'super_admin' || currentRole === 'editor';
  const canResetLog = currentRole === 'super_admin';

  const [analytics, setAnalytics] = useState<TelemetryAnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<QuickFilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<TopicCategoryId>('all');
  const [reviewFilter, setReviewFilter] = useState<FeedbackReviewStatus | 'all'>('all');
  const [searchDraft, setSearchDraft] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [confirmReset, setConfirmReset] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Selected interaction detail drawer/modal
  const [selectedEvent, setSelectedEvent] = useState<TelemetryEvent | null>(null);
  const [reviewStatusDraft, setReviewStatusDraft] = useState<FeedbackReviewStatus>('open');
  const [reviewNoteDraft, setReviewNoteDraft] = useState('');
  const [savingReview, setSavingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [copiedAnswer, setCopiedAnswer] = useState(false);

  const requestSeqRef = useRef(0);
  const foregroundInFlightRef = useRef(0);
  const silentInFlightRef = useRef(false);
  const didInitialSyncRef = useRef(false);
  const onSyncLocalOutboxRef = useRef(onSyncLocalOutbox);
  onSyncLocalOutboxRef.current = onSyncLocalOutbox;

  const loadAnalytics = useCallback(
    async (opts?: { syncOutbox?: boolean; nextOffset?: number; silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      if (silent && (silentInFlightRef.current || foregroundInFlightRef.current > 0)) return;
      const seq = ++requestSeqRef.current;
      if (silent) {
        silentInFlightRef.current = true;
      } else {
        foregroundInFlightRef.current += 1;
        setLoading(true);
      }
      try {
        if (opts?.syncOutbox) {
          await onSyncLocalOutboxRef.current();
        }
        const targetOffset = opts?.nextOffset ?? offset;
        const data = await fetchAdminTelemetry({
          filter: filterMode,
          category: categoryFilter,
          reviewStatus: reviewFilter,
          search: appliedSearch,
          limit: PAGE_SIZE,
          offset: targetOffset,
        });
        if (data && seq === requestSeqRef.current) {
          setAnalytics(data);
          setSelectedEvent((cur) => {
            if (!cur) return cur;
            const fresh = data.events.find((ev) => ev.eventId === cur.eventId);
            return fresh ? { ...cur, ...fresh } : cur;
          });
        }
      } finally {
        if (silent) {
          silentInFlightRef.current = false;
        } else {
          foregroundInFlightRef.current = Math.max(0, foregroundInFlightRef.current - 1);
          if (foregroundInFlightRef.current === 0) {
            setLoading(false);
          }
        }
      }
    },
    [appliedSearch, filterMode, offset, categoryFilter, reviewFilter]
  );

  // Sync outbox once on initial mount, then re-fetch on filter changes (single clean fetch, no duplicate)
  useEffect(() => {
    const syncNow = !didInitialSyncRef.current;
    didInitialSyncRef.current = true;
    void loadAnalytics({ syncOutbox: syncNow });
  }, [loadAnalytics]);

  // Live auto-refresh: server SSE push + cross-tab BroadcastChannel + window focus + 5s silent background poll
  useEffect(() => {
    if (effectiveOffline) return;
    let debounceTimer: number | null = null;
    const scheduleSilentRefresh = (delayMs = 180) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void loadAnalytics({ silent: true });
      }, delayMs);
    };

    const unsubLive = subscribeTelemetryLiveUpdates(() => {
      scheduleSilentRefresh(180);
    });

    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        scheduleSilentRefresh(120);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduleSilentRefresh(120);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAnalytics({ silent: true });
      }
    }, LIVE_POLL_INTERVAL_MS);

    return () => {
      unsubLive();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(pollId);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    };
  }, [effectiveOffline, loadAnalytics]);

  // Debounce search input
  useEffect(() => {
    const id = window.setTimeout(() => {
      const next = searchDraft.trim();
      setAppliedSearch((prev) => {
        if (prev !== next) setOffset(0);
        return next;
      });
    }, 260);
    return () => window.clearTimeout(id);
  }, [searchDraft]);

  // Escape key closes detail modal
  useEffect(() => {
    if (!selectedEvent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedEvent(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedEvent]);

  const openEventDetail = (ev: TelemetryEvent) => {
    setSelectedEvent(ev);
    setReviewStatusDraft(ev.reviewStatus || 'open');
    setReviewNoteDraft(ev.reviewNote || '');
    setReviewError(null);
    setCopiedAnswer(false);
  };

  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEvent || !canReviewFeedback) return;
    setSavingReview(true);
    setReviewError(null);
    try {
      const updated = await updateAdminFeedbackReview(selectedEvent.eventId, {
        reviewStatus: reviewStatusDraft,
        reviewNote: reviewNoteDraft.trim() || undefined,
      });
      setSelectedEvent(updated);
      onNotify(`Saved review status (${REVIEW_STATUS_LABELS[reviewStatusDraft]}).`);
      await loadAnalytics();
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Could not save review.');
    } finally {
      setSavingReview(false);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const full = await fetchAdminTelemetry({
        filter: filterMode,
        category: categoryFilter,
        reviewStatus: reviewFilter,
        search: appliedSearch,
        limit: 5000,
        offset: 0,
      });
      const rows = full?.events ?? analytics?.events ?? [];
      const header = [
        'eventId',
        'threadId',
        'turnIndex',
        'askedAtUtc',
        'syncedAtUtc',
        'userName',
        'userEmail',
        'userDomain',
        'originOffline',
        'executionMode',
        'modelLabel',
        'responseStatus',
        'category',
        'detectedLanguage',
        'intentTier',
        'latencyMs',
        'tokensGenerated',
        'devicePlatform',
        'isInstalledPwa',
        'appVersion',
        'kbRevision',
        'feedback',
        'feedbackReason',
        'feedbackNote',
        'reviewStatus',
        'reviewNote',
        'reviewedByEmail',
        'reviewedAtUtc',
        'citedDocuments',
        'question',
        'modelResponse',
      ];
      const csvLines = [
        header.join(','),
        ...rows.map((ev) =>
          [
            ev.eventId,
            ev.threadId || '',
            ev.turnIndex ?? 1,
            ev.timestamp,
            ev.syncedAt || '',
            ev.userName || '',
            ev.userEmail || '',
            ev.userDomain || '',
            ev.originOffline ? 'true' : 'false',
            ev.executionMode,
            ev.modelLabel,
            ev.responseStatus || 'ok',
            ev.category,
            ev.detectedLanguage,
            ev.intentTier,
            ev.latencyMs,
            ev.tokensGenerated ?? '',
            ev.devicePlatform || '',
            ev.isInstalledPwa === undefined ? '' : ev.isInstalledPwa ? 'true' : 'false',
            ev.appVersion || '',
            ev.kbRevision ?? '',
            ev.feedback || '',
            ev.feedbackReason || '',
            ev.feedbackNote || '',
            ev.reviewStatus || '',
            ev.reviewNote || '',
            ev.reviewedByEmail || '',
            ev.reviewedAt || '',
            ev.citedDocuments.join('; '),
            ev.query,
            ev.responseText || '',
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ].join('\n');
      downloadFile(
        `offgridpwa-questions-feedback-${new Date().toISOString().slice(0, 10)}.csv`,
        csvLines,
        'text/csv;charset=utf-8'
      );
      onNotify(`Exported ${rows.length} question & response record(s) to CSV.`);
    } finally {
      setExporting(false);
    }
  };

  const handleExportJson = async () => {
    setExporting(true);
    try {
      const full = await fetchAdminTelemetry({
        filter: filterMode,
        category: categoryFilter,
        reviewStatus: reviewFilter,
        search: appliedSearch,
        limit: 5000,
        offset: 0,
      });
      const payload = full ?? analytics ?? { totalQueries: 0, events: [] };
      downloadFile(
        `offgridpwa-questions-feedback-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(payload, null, 2),
        'application/json;charset=utf-8'
      );
      onNotify(`Exported ${payload.events.length} record(s) as JSON.`);
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmReset = async () => {
    try {
      const cleared = await resetAdminTelemetry();
      if (cleared) {
        setAnalytics(cleared);
        setOffset(0);
        setSelectedEvent(null);
        setConfirmReset(false);
        onNotify('Cleared all usage, answer, and feedback records.');
      }
    } catch (err) {
      setConfirmReset(false);
      onNotify(err instanceof Error ? err.message : 'Unable to clear log.');
    }
  };

  const events = analytics?.events ?? [];
  const filteredTotal = analytics?.filteredCount ?? events.length;
  const maxCategoryCount = Math.max(1, ...(analytics?.byCategory.map((p) => p.count) ?? [1]));
  const maxLangCount = Math.max(1, ...(analytics?.byLanguage.map((l) => l.count) ?? [1]));
  const isPostgresDb = analytics?.storageBackend === 'postgres';
  const startRow = filteredTotal === 0 ? 0 : offset + 1;
  const endRow = Math.min(filteredTotal, offset + events.length);

  return (
    <div id="admin-analytics-panel" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Analytics KPI Strip */}
      <section className="admin-kpi-grid" aria-label="Usage and Feedback Summary">
        <div className="admin-kpi-card">
          <span className="admin-kpi-label">Total Questions</span>
          <span className="admin-kpi-value" id="analytics-kpi-total">
            {analytics?.totalQueries ?? 0}
          </span>
          <span className="admin-kpi-sub">
            {analytics?.onlineQueries ?? 0} online · {analytics?.offlineSyncedQueries ?? 0} offline
            {(analytics?.uniqueUsers ?? 0) > 0
              ? ` · ${analytics?.uniqueUsers} ${analytics?.uniqueUsers === 1 ? 'user' : 'users'}`
              : ''}
          </span>
        </div>

        <div className="admin-kpi-card">
          <span className="admin-kpi-label">Answered Offline</span>
          <span className="admin-kpi-value" id="analytics-kpi-offline">
            {analytics?.offlineSyncedQueries ?? 0}
          </span>
          <span className="admin-kpi-sub">
            {pendingLocalOutboxCount > 0
              ? `${pendingLocalOutboxCount} waiting on this device`
              : `Avg reply time: ${formatLatency(analytics?.avgLatencyMs)}`}
          </span>
        </div>

        <div className="admin-kpi-card">
          <span className="admin-kpi-label">
            <IconThumbUp size={12} />
            <span>Helpful Rate</span>
          </span>
          <span className="admin-kpi-value" id="analytics-kpi-helpful-rate">
            {analytics?.helpfulRatePct !== null && analytics?.helpfulRatePct !== undefined
              ? `${analytics.helpfulRatePct}%`
              : 'N/A'}
          </span>
          <span className="admin-kpi-sub">
            {analytics?.helpfulCount ?? 0} helpful{' '}
            {(analytics?.helpfulCount ?? 0) === 1 ? 'vote' : 'votes'}
          </span>
        </div>

        <div className="admin-kpi-card">
          <span className="admin-kpi-label">
            <IconThumbDown size={12} />
            <span>Reported Issues</span>
          </span>
          <span className="admin-kpi-value" id="analytics-kpi-flagged">
            {analytics?.flaggedCount ?? 0}
          </span>
          <span className="admin-kpi-sub">
            {analytics?.openFlaggedCount ?? 0} open for policy review
          </span>
        </div>
      </section>

      {/* Toolbar & Summary Breakdown */}
      <section className="admin-panel-card">
        <div className="admin-toolbar">
          <div className="admin-action-group">
            <button
              id="btn-refresh-analytics"
              type="button"
              className="btn-primary compact"
              disabled={loading}
              onClick={() => void loadAnalytics({ syncOutbox: true })}
            >
              <IconRefresh size={13} />
              <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
            </button>

            <span
              id="analytics-db-badge"
              className={`status-chip ${isPostgresDb ? 'ready' : 'instant'}`}
              title={
                isPostgresDb
                  ? 'All questions, answers, and feedback are saved permanently in PostgreSQL'
                  : 'Using local file/memory storage'
              }
            >
              {isPostgresDb ? 'POSTGRESQL' : 'LOCAL STORAGE'}
            </span>

            {!effectiveOffline && (
              <span
                id="analytics-live-badge"
                className="status-chip ready"
                title="New questions and user feedback appear here automatically"
              >
                LIVE UPDATES
              </span>
            )}

            {pendingLocalOutboxCount > 0 && (
              <button
                id="btn-analytics-sync-outbox"
                type="button"
                className="btn-secondary compact"
                onClick={() => void loadAnalytics({ syncOutbox: true })}
              >
                Sync {pendingLocalOutboxCount} Pending
              </button>
            )}
          </div>

          <div className="admin-action-group">
            <button
              id="btn-export-telemetry-csv"
              type="button"
              className="btn-secondary compact"
              disabled={exporting}
              onClick={() => void handleExportCsv()}
            >
              <IconDownload size={13} />
              <span>Export CSV</span>
            </button>
            <button
              id="btn-export-telemetry-json"
              type="button"
              className="btn-secondary compact"
              disabled={exporting}
              onClick={() => void handleExportJson()}
            >
              <IconDownload size={13} />
              <span>Export JSON</span>
            </button>
            {canResetLog &&
              (confirmReset ? (
                <>
                  <button
                    id="btn-confirm-reset-telemetry"
                    type="button"
                    className="btn-danger-ghost"
                    onClick={() => void handleConfirmReset()}
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    className="btn-secondary compact"
                    onClick={() => setConfirmReset(false)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  id="btn-reset-telemetry"
                  type="button"
                  className="btn-danger-ghost"
                  onClick={() => setConfirmReset(true)}
                >
                  <IconTrash size={13} />
                  <span>Clear Log</span>
                </button>
              ))}
          </div>
        </div>

        {/* Two-Column Breakdown: Topic Demand & Languages */}
        <div className="analytics-breakdown-grid">
          <div className="analytics-subcard">
            <h3 className="vault-section-title">Top Policy Categories</h3>
            {analytics && analytics.byCategory.length > 0 ? (
              <div className="analytics-bar-list">
                {analytics.byCategory.map((item) => {
                  const label = getCategoryShortLabel(item.category, categories);
                  const pct = Math.max(8, Math.round((item.count / maxCategoryCount) * 100));
                  return (
                    <div key={item.category} className="analytics-bar-row">
                      <div className="analytics-bar-labels">
                        <span>{label}</span>
                        <span className="setting-mono-val">{item.count}</span>
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ transform: `scaleX(${pct / 100})` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="vault-desc">No questions recorded yet.</p>
            )}
          </div>

          <div className="analytics-subcard">
            <h3 className="vault-section-title">Languages Used</h3>
            {analytics && analytics.byLanguage.length > 0 ? (
              <div className="analytics-bar-list">
                {analytics.byLanguage.map((item) => {
                  const pct = Math.max(8, Math.round((item.count / maxLangCount) * 100));
                  return (
                    <div key={item.language} className="analytics-bar-row">
                      <div className="analytics-bar-labels">
                        <span>{item.language}</span>
                        <span className="setting-mono-val">{item.count}</span>
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill emerald"
                          style={{ transform: `scaleX(${pct / 100})` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="vault-desc">
                Automatically tracks languages detected across user inquiries globally.
              </p>
            )}
          </div>
        </div>

        {/* Compact Model & Speed Breakdown */}
        {analytics?.byModel && analytics.byModel.length > 0 && (
          <div className="analytics-model-strip" aria-label="Models used and average speed">
            {analytics.byModel.map((m) => (
              <div key={m.model} className="analytics-model-pill">
                <span className="analytics-model-name">{shortModelLabel(m.model)}</span>
                <span className="setting-mono-val">
                  {m.count} · {formatLatency(m.avgLatencyMs)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Most Common Field Questions */}
        {analytics && analytics.topQueries.length > 0 && (
          <div className="analytics-subcard">
            <h3 className="vault-section-title">Most Common Questions</h3>
            <div className="analytics-top-queries">
              {analytics.topQueries.map((tq, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="analytics-top-query-row interactive-row"
                  onClick={() => {
                    setSearchDraft(tq.query);
                    setAppliedSearch(tq.query);
                    setOffset(0);
                  }}
                  title="Filter log by this question"
                >
                  <span className="analytics-rank-num">#{idx + 1}</span>
                  <span className="analytics-query-text">{tq.query}</span>
                  <span className="status-chip instant">{tq.count}×</span>
                  {tq.flaggedCount > 0 && (
                    <span className="status-chip superseded">
                      <IconThumbDown size={11} />
                      <span>{tq.flaggedCount}</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Questions, Model Responses & Feedback Log */}
      <section className="admin-panel-card" aria-labelledby="analytics-audit-heading">
        <div className="admin-toolbar">
          <h3 id="analytics-audit-heading" className="vault-section-title">
            Questions, Model Answers &amp; Feedback ({filteredTotal})
          </h3>
          <div className="program-filter-strip" role="tablist" aria-label="Filter question logs">
            <button
              id="analytics-filter-all"
              type="button"
              role="tab"
              aria-selected={filterMode === 'all'}
              className={`filter-pill ${filterMode === 'all' ? 'selected' : ''}`}
              onClick={() => {
                setFilterMode('all');
                setOffset(0);
              }}
            >
              All ({analytics?.totalQueries ?? 0})
            </button>
            <button
              id="analytics-filter-flagged"
              type="button"
              role="tab"
              aria-selected={filterMode === 'flagged'}
              className={`filter-pill ${filterMode === 'flagged' ? 'selected' : ''}`}
              onClick={() => {
                setFilterMode('flagged');
                setOffset(0);
              }}
            >
              <IconThumbDown size={12} />
              <span>Reported ({analytics?.flaggedCount ?? 0})</span>
            </button>
            <button
              id="analytics-filter-helpful"
              type="button"
              role="tab"
              aria-selected={filterMode === 'helpful'}
              className={`filter-pill ${filterMode === 'helpful' ? 'selected' : ''}`}
              onClick={() => {
                setFilterMode('helpful');
                setOffset(0);
              }}
            >
              <IconThumbUp size={12} />
              <span>Helpful ({analytics?.helpfulCount ?? 0})</span>
            </button>
            <button
              id="analytics-filter-offline"
              type="button"
              role="tab"
              aria-selected={filterMode === 'offline'}
              className={`filter-pill ${filterMode === 'offline' ? 'selected' : ''}`}
              onClick={() => {
                setFilterMode('offline');
                setOffset(0);
              }}
            >
              Offline Synced ({analytics?.offlineSyncedQueries ?? 0})
            </button>
            {(analytics?.errorCount ?? 0) > 0 && (
              <button
                id="analytics-filter-error"
                type="button"
                role="tab"
                aria-selected={filterMode === 'error'}
                className={`filter-pill ${filterMode === 'error' ? 'selected' : ''}`}
                onClick={() => {
                  setFilterMode('error');
                  setOffset(0);
                }}
              >
                Errors ({analytics?.errorCount ?? 0})
              </button>
            )}
          </div>
        </div>

        {/* Search & Secondary Filters */}
        <div className="analytics-search-bar">
          <div className="analytics-search-input-wrap">
            <IconSearch size={14} />
            <input
              id="analytics-search-input"
              type="search"
              className="setting-input"
              placeholder="Search questions, model answers, users, or policy codes..."
              aria-label="Search questions, model answers, users, or policy codes"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
            />
          </div>

          <select
            id="analytics-category-select"
            className="setting-select compact-select"
            aria-label="Filter by topic category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="all">All Topics</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.shortLabel}
              </option>
            ))}
          </select>

          <select
            id="analytics-review-select"
            className="setting-select compact-select"
            aria-label="Filter by review status"
            value={reviewFilter}
            onChange={(e) => {
              setReviewFilter(e.target.value as FeedbackReviewStatus | 'all');
              setOffset(0);
            }}
          >
            <option value="all">All Review Statuses</option>
            <option value="open">Open</option>
            <option value="in_review">In Review</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>

          {(searchDraft || categoryFilter !== 'all' || reviewFilter !== 'all' || filterMode !== 'all') && (
            <button
              type="button"
              className="btn-secondary compact"
              onClick={() => {
                setFilterMode('all');
                setCategoryFilter('all');
                setReviewFilter('all');
                setSearchDraft('');
                setAppliedSearch('');
                setOffset(0);
              }}
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="analytics-table-wrap">
          {events.length === 0 ? (
            <p className="vault-desc" style={{ padding: '10px 2px' }}>
              {loading
                ? 'Loading questions and answers...'
                : 'No records match these filters yet. Ask a question (online or offline) or submit feedback to see it saved here.'}
            </p>
          ) : (
            <table className="rbac-table" id="analytics-events-table">
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Question &amp; Model Answer</th>
                  <th>Connection &amp; Model</th>
                  <th>Language</th>
                  <th>Feedback</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => {
                  const answerPreview = stripMarkdownPreview(ev.responseText, 165);
                  return (
                    <tr key={ev.eventId} data-event-id={ev.eventId}>
                      <td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.72rem',
                        }}
                      >
                        <div>{ev.timestamp.slice(0, 19).replace('T', ' ')}</div>
                        <div className="setting-hint" style={{ marginTop: '2px' }}>
                          {formatLatency(ev.latencyMs)}
                        </div>
                      </td>
                      <td className="analytics-qa-cell">
                        <div className="analytics-question-line">{ev.query}</div>
                        {answerPreview ? (
                          <div className="analytics-answer-preview">{answerPreview}</div>
                        ) : ev.errorMessage ? (
                          <div className="analytics-answer-preview error-text">
                            Error: {ev.errorMessage}
                          </div>
                        ) : (
                          <div className="analytics-answer-preview muted-text">
                            No answer text recorded
                          </div>
                        )}
                        <div className="analytics-meta-line">
                          {(ev.userName || ev.userEmail) && (
                            <span>
                              {ev.userName
                                ? `${ev.userName}${ev.userEmail ? ` (${ev.userEmail})` : ''}`
                                : ev.userEmail}
                            </span>
                          )}
                          {ev.citedDocuments.length > 0 && (
                            <span>Cited: {ev.citedDocuments.slice(0, 3).join(' · ')}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                            {ev.originOffline ? (
                              <span className="status-chip busy">OFFLINE SYNCED</span>
                            ) : (
                              <span className="status-chip ready">ONLINE</span>
                            )}
                            {ev.responseStatus === 'error' && (
                              <span className="status-chip superseded">ERROR</span>
                            )}
                          </div>
                          <span className="setting-hint">
                            {shortModelLabel(ev.modelLabel)} · {formatModeLabel(ev.executionMode)}
                          </span>
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div>{ev.detectedLanguage}</div>
                        <div className="setting-hint">
                          {getCategoryShortLabel(ev.category, categories)}
                        </div>
                      </td>
                      <td>
                        {ev.feedback === 'up' ? (
                          <span className="status-chip ready">
                            <IconThumbUp size={11} />
                            <span>Helpful</span>
                          </span>
                        ) : ev.feedback === 'down' ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                              <span className="status-chip superseded">
                                <IconThumbDown size={11} />
                                <span>Reported</span>
                              </span>
                              {ev.reviewStatus && (
                                <span
                                  className={`starter-lang-tag review-tag-${ev.reviewStatus}`}
                                >
                                  {REVIEW_STATUS_LABELS[ev.reviewStatus]}
                                </span>
                              )}
                            </div>
                            {ev.feedbackReason && (
                              <span className="setting-hint" style={{ fontWeight: 600 }}>
                                {ev.feedbackReason}
                              </span>
                            )}
                            {ev.feedbackNote && ev.feedbackNote !== ev.feedbackReason && (
                              <span
                                className="setting-hint"
                                style={{ color: 'var(--status-danger-ink)' }}
                              >
                                {ev.feedbackNote}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="starter-lang-tag">No rating</span>
                        )}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          id={`btn-view-event-${ev.eventId}`}
                          type="button"
                          className="btn-secondary compact"
                          onClick={() => openEventDetail(ev)}
                        >
                          <IconEye size={12} />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination */}
        {filteredTotal > PAGE_SIZE && (
          <div className="analytics-pagination">
            <span className="setting-hint">
              Showing {startRow}–{endRow} of {filteredTotal}
            </span>
            <div className="admin-action-group">
              <button
                type="button"
                className="btn-secondary compact"
                disabled={offset === 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn-secondary compact"
                disabled={!analytics?.hasMore || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Full Question, Model Answer & Feedback Detail Modal */}
      {selectedEvent &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="modal-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedEvent(null);
            }}
          >
            <div
              id="analytics-detail-modal"
              className="modal-panel analytics-detail-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="analytics-detail-title"
            >
              <div className="modal-header">
                <div>
                  <h3 id="analytics-detail-title" className="modal-title">
                    Question &amp; Answer Details
                  </h3>
                  <div className="setting-hint">
                    {selectedEvent.timestamp.slice(0, 19).replace('T', ' ')} UTC
                    {selectedEvent.userEmail
                      ? ` · ${selectedEvent.userName ? `${selectedEvent.userName} (${selectedEvent.userEmail})` : selectedEvent.userEmail}`
                      : ''}
                  </div>
                </div>
                <button
                  id="btn-close-analytics-detail"
                  type="button"
                  className="icon-btn"
                  aria-label="Close details"
                  onClick={() => setSelectedEvent(null)}
                >
                  <IconClose size={16} />
                </button>
              </div>

              <div className="modal-body analytics-detail-body">
                {/* Question Block */}
                <div className="analytics-detail-block">
                  <div className="analytics-detail-label-row">
                    <span className="kv-metric-label">User Question</span>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <span className="starter-program-tag">
                        {getCategoryShortLabel(selectedEvent.category, categories)}
                      </span>
                      <span className="starter-lang-tag">{selectedEvent.detectedLanguage}</span>
                      <span className="starter-lang-tag">
                        {formatIntentLabel(selectedEvent.intentTier)}
                      </span>
                    </div>
                  </div>
                  <div className="analytics-detail-question">{selectedEvent.query}</div>
                </div>

                {/* Full Model Response Block */}
                <div className="analytics-detail-block">
                  <div className="analytics-detail-label-row">
                    <span className="kv-metric-label">
                      Model Answer ({shortModelLabel(selectedEvent.modelLabel)})
                    </span>
                    {selectedEvent.responseText && (
                      <button
                        type="button"
                        className="btn-secondary compact"
                        onClick={() => {
                          void navigator.clipboard?.writeText(selectedEvent.responseText || '');
                          setCopiedAnswer(true);
                          window.setTimeout(() => setCopiedAnswer(false), 1800);
                        }}
                      >
                        {copiedAnswer ? <IconCheck size={12} /> : <IconCopy size={12} />}
                        <span>{copiedAnswer ? 'Copied' : 'Copy Answer'}</span>
                      </button>
                    )}
                  </div>
                  {selectedEvent.responseText ? (
                    <div className="analytics-detail-answer" id="analytics-detail-answer">
                      <MarkdownView markdown={selectedEvent.responseText} />
                    </div>
                  ) : selectedEvent.errorMessage ? (
                    <div className="admin-inline-error">{selectedEvent.errorMessage}</div>
                  ) : (
                    <p className="vault-desc">No model response text was stored for this entry.</p>
                  )}
                </div>

                {/* Cited Policy Guides */}
                {(selectedEvent.citations?.length || selectedEvent.citedDocuments.length > 0) && (
                  <div className="analytics-detail-block">
                    <span className="kv-metric-label">Cited Policy Guides</span>
                    {selectedEvent.citations && selectedEvent.citations.length > 0 ? (
                      <div className="analytics-citations-list">
                        {selectedEvent.citations.map((c, idx) => (
                          <div key={`${c.sectionId}-${idx}`} className="analytics-citation-item">
                            <strong>{c.documentCode}</strong>
                            {c.sectionTitle && <span> — {c.sectionTitle}</span>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="analytics-citations-chips">
                        {selectedEvent.citedDocuments.map((code, idx) => (
                          <span key={`${code}-${idx}`} className="starter-program-tag">
                            {code}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Usage & Device Details */}
                <div className="analytics-detail-block">
                  <span className="kv-metric-label">Session &amp; Response Details</span>
                  <div className="analytics-detail-grid">
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Mode</div>
                      <div className="kv-metric-value">
                        {selectedEvent.originOffline ? 'Asked Offline' : 'Asked Online'} ·{' '}
                        {formatModeLabel(selectedEvent.executionMode)}
                      </div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Response Time</div>
                      <div className="kv-metric-value">{formatLatency(selectedEvent.latencyMs)}</div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Device &amp; App</div>
                      <div className="kv-metric-value">
                        {selectedEvent.devicePlatform || 'Unknown'}
                        {selectedEvent.isInstalledPwa !== undefined
                          ? selectedEvent.isInstalledPwa
                            ? ' · Installed App'
                            : ' · Browser'
                          : ''}
                      </div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Version &amp; Policy Rev</div>
                      <div className="kv-metric-value">
                        {selectedEvent.appVersion ? `v${selectedEvent.appVersion}` : '—'}
                        {selectedEvent.kbRevision ? ` · Policy #${selectedEvent.kbRevision}` : ''}
                      </div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Reply Length</div>
                      <div className="kv-metric-value">
                        {selectedEvent.tokensGenerated !== undefined
                          ? `${selectedEvent.tokensGenerated} words/tokens`
                          : selectedEvent.responseText
                            ? `${selectedEvent.responseText.length} chars`
                            : '—'}
                      </div>
                    </div>
                    <div className="kv-metric-box">
                      <div className="kv-metric-label">Saved to Server (UTC)</div>
                      <div className="kv-metric-value">
                        {selectedEvent.syncedAt
                          ? selectedEvent.syncedAt.slice(0, 19).replace('T', ' ')
                          : '—'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* User Feedback & SME Review */}
                <div className="analytics-detail-block">
                  <span className="kv-metric-label">User Feedback &amp; Policy Review</span>
                  {!selectedEvent.feedback ? (
                    <p className="vault-desc">The user has not rated this answer yet.</p>
                  ) : (
                    <>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        {selectedEvent.feedback === 'up' ? (
                          <span className="status-chip ready">
                            <IconThumbUp size={12} />
                            <span>Marked Helpful</span>
                          </span>
                        ) : (
                          <span className="status-chip superseded">
                            <IconThumbDown size={12} />
                            <span>Reported Issue</span>
                          </span>
                        )}
                        {selectedEvent.feedbackReason && (
                          <span className="starter-program-tag">{selectedEvent.feedbackReason}</span>
                        )}
                        {selectedEvent.reviewStatus && (
                          <span className={`starter-lang-tag review-tag-${selectedEvent.reviewStatus}`}>
                            {REVIEW_STATUS_LABELS[selectedEvent.reviewStatus]}
                          </span>
                        )}
                      </div>

                      {selectedEvent.feedbackNote && (
                        <div className="analytics-feedback-quote">
                          &ldquo;{selectedEvent.feedbackNote}&rdquo;
                        </div>
                      )}

                      {canReviewFeedback ? (
                        <form
                          id="analytics-review-form"
                          className="analytics-review-form"
                          onSubmit={(e) => void handleSaveReview(e)}
                        >
                          <div className="setting-row-2col">
                            <div className="setting-field">
                              <label htmlFor="analytics-review-status" className="setting-label">
                                Review Status
                              </label>
                              <select
                                id="analytics-review-status"
                                className="setting-select"
                                value={reviewStatusDraft}
                                onChange={(e) =>
                                  setReviewStatusDraft(e.target.value as FeedbackReviewStatus)
                                }
                              >
                                <option value="open">Open</option>
                                <option value="in_review">In Review</option>
                                <option value="resolved">Resolved</option>
                                <option value="dismissed">Dismissed</option>
                              </select>
                            </div>
                            <div className="setting-field">
                              <label htmlFor="analytics-review-note" className="setting-label">
                                Reviewer Note (Optional)
                              </label>
                              <input
                                id="analytics-review-note"
                                type="text"
                                className="setting-input"
                                placeholder="e.g., Updated POL-2026-01 approval wording"
                                value={reviewNoteDraft}
                                onChange={(e) => setReviewNoteDraft(e.target.value)}
                              />
                            </div>
                          </div>
                          {reviewError && (
                            <div className="admin-inline-error" role="alert">
                              {reviewError}
                            </div>
                          )}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span className="setting-hint">
                              {selectedEvent.reviewedByEmail
                                ? `Last reviewed by ${selectedEvent.reviewedByEmail}`
                                : 'Not reviewed by an admin yet'}
                            </span>
                            <button
                              id="btn-save-feedback-review"
                              type="submit"
                              className="btn-primary compact"
                              disabled={savingReview}
                            >
                              {savingReview ? 'Saving...' : 'Save Review'}
                            </button>
                          </div>
                        </form>
                      ) : selectedEvent.reviewNote ? (
                        <div className="setting-hint">
                          Reviewer note: {selectedEvent.reviewNote}
                          {selectedEvent.reviewedByEmail
                            ? ` (${selectedEvent.reviewedByEmail})`
                            : ''}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
