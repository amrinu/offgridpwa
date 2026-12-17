import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_SHARD_COUNT } from '../storage/opfsVault';
import type {
  AiModelState,
  BrandingConfig,
  ChatMessage,
  CitationRef,
  OpfsVaultState,
  RoutingMode,
  TelemetryFeedbackRating,
  TopicCategory,
  TopicCategoryId,
} from '../types';
import {
  IconArrowUp,
  IconBook,
  IconCheck,
  IconCopy,
  IconQuote,
  IconSparkle,
  IconStop,
  IconThumbDown,
  IconThumbUp,
  IconZap,
} from './Icons';
import { MarkdownView } from './MarkdownView';

interface ChatWorkspaceProps {
  branding: BrandingConfig;
  categories: TopicCategory[];
  activeGuideCount: number;
  totalShardCount?: number;
  cloudAiAvailable?: boolean;
  messages: ChatMessage[];
  categoryFilter: TopicCategoryId;
  onSelectCategoryFilter: (cat: TopicCategoryId) => void;
  onSendQuery: (query: string) => void;
  onStopGeneration: () => void;
  onOpenCitation: (sectionId: string) => void;
  onSubmitFeedback: (
    messageId: string,
    rating: TelemetryFeedbackRating,
    note?: string,
    reason?: string
  ) => void;
  isThinking: boolean;
  aiState: AiModelState;
  vaultState: OpfsVaultState;
  effectiveOffline: boolean;
  isPreparingOffline: boolean;
  routingMode: RoutingMode;
  activeTurnRoute: 'cloud' | 'local';
  onPrepareOfflineAll: () => void;
  onActivateNeuralAi: () => void;
  onOpenVaultSettings: () => void;
}

const FEEDBACK_REASON_CHIPS = [
  'Outdated Policy',
  'Wrong Detail',
  'Too General',
  'Unclear Wording',
];

interface VerbatimQuoteSectionProps {
  messageId: string;
  citations: CitationRef[];
  expanded: boolean;
  onToggleExpand: () => void;
  onOpenCitation: (sectionId: string) => void;
}

function formatCitationLabel(documentCode: string, sectionCode: string): string {
  const cleanDoc = (documentCode || '').trim();
  const cleanSection = (sectionCode || '').trim();
  if (!cleanSection || cleanDoc.toLowerCase().includes(cleanSection.toLowerCase())) {
    return cleanDoc || cleanSection;
  }
  return `${cleanDoc} · ${cleanSection}`;
}

const VerbatimQuoteSection: React.FC<VerbatimQuoteSectionProps> = ({
  messageId,
  citations,
  expanded,
  onToggleExpand,
  onOpenCitation,
}) => {
  const verbatimCits = citations.filter(
    (c) => typeof c.verbatimClause === 'string' && c.verbatimClause.trim().length > 0
  );
  if (verbatimCits.length === 0) return null;
  const visibleVerbatims = expanded ? verbatimCits : verbatimCits.slice(0, 1);
  return (
    <div
      className="verbatim-quote-card"
      id={`verbatim-drawer-${messageId}`}
      aria-label="Official Policy Text Verbatim"
    >
      <div className="verbatim-quote-header">
        <span className="verbatim-quote-title">
          <IconQuote size={12} />
          <span>Official Policy Quote</span>
        </span>
        <div className="verbatim-quote-meta-right">
          <span className="verbatim-active-tag">
            Active
            {verbatimCits[0].effectiveDate ? ` · ${verbatimCits[0].effectiveDate}` : ''}
          </span>
          {verbatimCits.length > 1 && (
            <button type="button" className="verbatim-toggle-btn" onClick={onToggleExpand}>
              {expanded ? 'Show less' : `+${verbatimCits.length - 1} more`}
            </button>
          )}
        </div>
      </div>

      {visibleVerbatims.map((vc) => (
        <div key={vc.sectionId} className="verbatim-quote-item">
          <blockquote className="verbatim-quote-text">&ldquo;{vc.verbatimClause}&rdquo;</blockquote>
          <button
            type="button"
            className="verbatim-source-link"
            onClick={() => onOpenCitation(vc.sectionId)}
          >
            {formatCitationLabel(vc.documentCode, vc.sectionCode)} — Read full guide
          </button>
        </div>
      ))}
    </div>
  );
};

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  branding,
  categories,
  activeGuideCount,
  totalShardCount = DEFAULT_SHARD_COUNT,
  cloudAiAvailable = true,
  messages,
  categoryFilter,
  onSelectCategoryFilter,
  onSendQuery,
  onStopGeneration,
  onOpenCitation,
  onSubmitFeedback,
  isThinking,
  aiState,
  vaultState,
  effectiveOffline,
  isPreparingOffline,
  routingMode,
  activeTurnRoute,
  onPrepareOfflineAll,
  onActivateNeuralAi,
  onOpenVaultSettings,
}) => {
  void onActivateNeuralAi;
  void onOpenVaultSettings;
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedVerbatimIds, setExpandedVerbatimIds] = useState<Record<string, boolean>>({});
  const [openDownFeedbackId, setOpenDownFeedbackId] = useState<string | null>(null);
  const [feedbackNoteDraft, setFeedbackNoteDraft] = useState('');
  const [selectedFeedbackChip, setSelectedFeedbackChip] = useState<string>('');
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isAiBusy = aiState.status === 'downloading' || aiState.status === 'initializing';
  const isGemmaReady = aiState.status === 'neural-ready';
  const isHybridOnline = !effectiveOffline && routingMode === 'hybrid-auto' && cloudAiAvailable;
  const isFullyOfflineReady =
    isGemmaReady && vaultState.syncedShards.length >= Math.max(1, totalShardCount);

  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    if (messages.length === 0 && !isThinking) {
      el.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages, isThinking]);

  const resetTextareaHeight = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(150, e.target.scrollHeight)}px`;
  };

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || isThinking) return;
    setDraft('');
    resetTextareaHeight();
    onSendQuery(trimmed);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitDraft();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitDraft();
    }
  };

  const handleCopyTurn = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(msgId);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === msgId ? null : cur));
      }, 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const allStarters = branding.starterPrompts || [];
  const filteredStarters =
    categoryFilter === 'all'
      ? allStarters
      : allStarters.filter((p) => p.category === categoryFilter);
  const visibleStarters = (filteredStarters.length > 0 ? filteredStarters : allStarters).slice(
    0,
    4
  );

  const logoSrc = branding.logoDataUrl || '/icons/icon.svg';

  return (
    <main className="chat-stage" aria-label="Policy Assistant">
      <div ref={scrollAreaRef} className="chat-scroll-area" id="chat-thread-container">
        <div className="chat-inner">
          {messages.length === 0 ? (
            <section className="welcome-hero" aria-labelledby="welcome-heading">
              <div className="welcome-emblem-wrap">
                <img
                  id="welcome-brand-logo"
                  src={logoSrc}
                  alt={`${branding.appName} logo`}
                  className="welcome-emblem-img"
                />
              </div>

              <div className="welcome-copy">
                <h2 id="welcome-heading">{branding.welcomeHeadline}</h2>
                <p id="welcome-subtitle">{branding.welcomeSubtitle}</p>
              </div>

              {/* Calm, jargon-free readiness indicator + single clear offline setup button */}
              <div id="gemma-inline-card" className="welcome-status-strip">
                <span
                  id="inline-ai-status"
                  data-ai-status={aiState.status}
                  data-compute-backend={aiState.computeBackend || ''}
                  className={`status-chip ${
                    isGemmaReady || isHybridOnline ? 'ready' : isAiBusy ? 'busy' : 'instant'
                  }`}
                >
                  {isFullyOfflineReady
                    ? 'Ready offline'
                    : isGemmaReady
                      ? 'Offline assistant ready'
                      : isAiBusy
                        ? `Saving offline · ${aiState.progressPct}%`
                        : isHybridOnline
                          ? `Online · ${activeGuideCount} policy guides`
                          : 'Offline setup needed'}
                </span>

                {!isFullyOfflineReady && (
                  <button
                    id="btn-welcome-prepare-offline"
                    type="button"
                    className="btn-soft-brand compact"
                    disabled={
                      isAiBusy ||
                      isPreparingOffline ||
                      vaultState.syncingMode !== 'idle' ||
                      (effectiveOffline && !aiState.cachedInBrowser)
                    }
                    onClick={onPrepareOfflineAll}
                  >
                    <IconZap size={12} />
                    <span>
                      {isPreparingOffline || isAiBusy
                        ? 'Saving for offline...'
                        : aiState.resumeState?.hasPartialDownload
                          ? 'Resume Offline Setup'
                          : 'Save for Offline'}
                    </span>
                  </button>
                )}
              </div>

              <div className="starter-grid">
                {visibleStarters.map((card) => (
                  <button
                    key={card.id}
                    id={`starter-${card.id}`}
                    type="button"
                    className="starter-card"
                    onClick={() => onSendQuery(card.prompt)}
                  >
                    <div className="starter-card-meta">
                      <span className="starter-program-tag">{card.badge}</span>
                      <span className="starter-lang-tag">{card.language}</span>
                    </div>
                    <div className="starter-card-title">{card.title}</div>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            messages.map((msg, idx) => {
              const isLast = idx === messages.length - 1;
              return (
                <article
                  key={msg.id}
                  className={`msg-row ${msg.role}`}
                  data-role={msg.role}
                >
                  {msg.role === 'user' ? (
                    <div className="user-bubble">{msg.content}</div>
                  ) : (
                    <div className="assistant-card">
                      {msg.content ? (
                        <div className="assistant-markdown-wrap">
                          <MarkdownView markdown={msg.content} />
                          {msg.isStreaming && (
                            <span className="streaming-cursor" aria-hidden="true" />
                          )}
                        </div>
                      ) : (
                        <p className="thinking-inline-text">
                          <IconSparkle size={14} />
                          <span>
                            {activeTurnRoute === 'cloud' && !effectiveOffline
                              ? 'Checking policy guides...'
                              : 'Working offline on this device...'}
                          </span>
                        </p>
                      )}

                      {!msg.isStreaming && msg.citations && msg.citations.length > 0 && (
                        <>
                          <div className="citations-strip">
                            <div className="citation-pills">
                              {msg.citations.map((cit: CitationRef) => (
                                <button
                                  key={cit.sectionId}
                                  id={`citation-btn-${msg.id}-${cit.sectionId}`}
                                  type="button"
                                  className="citation-pill"
                                  onClick={() => onOpenCitation(cit.sectionId)}
                                  title="Open full policy guide offline"
                                >
                                  <IconBook size={12} />
                                  <span>{formatCitationLabel(cit.documentCode, cit.sectionCode)}</span>
                                </button>
                              ))}
                            </div>
                          </div>

                          <VerbatimQuoteSection
                            messageId={msg.id}
                            citations={msg.citations}
                            expanded={Boolean(expandedVerbatimIds[msg.id])}
                            onToggleExpand={() =>
                              setExpandedVerbatimIds((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }))
                            }
                            onOpenCitation={onOpenCitation}
                          />
                        </>
                      )}

                      {!msg.isStreaming && msg.content && (
                        <div className="assistant-footer-block">
                          <div className="assistant-footer-row">
                            <div
                              className="telemetry-bar"
                              data-engine-tier={msg.telemetry?.engineTier || ''}
                              data-model-label={msg.telemetry?.modelLabel || ''}
                              data-compute-backend={msg.telemetry?.computeBackend || ''}
                              data-tokens={
                                msg.telemetry ? String(msg.telemetry.tokensGenerated) : ''
                              }
                              data-intent-tier={msg.telemetry?.intentTier || ''}
                              data-failover={msg.telemetry?.failoverFromCloud ? 'true' : 'false'}
                              data-offline-verified={
                                msg.telemetry?.offlineVerified ? 'true' : 'false'
                              }
                            >
                              {msg.telemetry ? (
                                <span className="telemetry-ok">
                                  {msg.telemetry.engineTier === 'cloud-ai'
                                    ? msg.telemetry.intentTier === 'out-of-scope'
                                      ? 'Answered online · Organization policies only'
                                      : 'Answered online'
                                    : msg.telemetry.failoverFromCloud
                                      ? 'Answered offline (connection lost)'
                                      : msg.telemetry.intentTier === 'out-of-scope'
                                        ? 'Answered offline · Organization policies only'
                                        : 'Answered offline on this device'}
                                </span>
                              ) : null}
                            </div>

                            <div className="turn-actions-group">
                              <button
                                id={`btn-feedback-up-${msg.id}`}
                                type="button"
                                className={`feedback-btn ${msg.feedback === 'up' ? 'active-up' : ''}`}
                                aria-pressed={msg.feedback === 'up'}
                                aria-label="Mark response helpful"
                                title="Helpful response"
                                onClick={() => {
                                  setOpenDownFeedbackId((cur) => (cur === msg.id ? null : cur));
                                  onSubmitFeedback(msg.id, 'up');
                                }}
                              >
                                <IconThumbUp size={12} />
                                <span>{msg.feedback === 'up' ? 'Helpful ✓' : 'Helpful'}</span>
                              </button>

                              <button
                                id={`btn-feedback-down-${msg.id}`}
                                type="button"
                                className={`feedback-btn ${msg.feedback === 'down' ? 'active-down' : ''}`}
                                aria-pressed={msg.feedback === 'down'}
                                aria-label="Report an issue with this response"
                                title="Report issue or inaccuracy"
                                onClick={() => {
                                  if (openDownFeedbackId === msg.id) {
                                    setOpenDownFeedbackId(null);
                                  } else {
                                    setOpenDownFeedbackId(msg.id);
                                    setSelectedFeedbackChip(msg.feedbackReason || '');
                                    setFeedbackNoteDraft(msg.feedbackNote || '');
                                  }
                                }}
                              >
                                <IconThumbDown size={12} />
                                <span>{msg.feedback === 'down' ? 'Reported' : 'Report'}</span>
                              </button>

                              <button
                                type="button"
                                className="copy-turn-btn"
                                onClick={() => void handleCopyTurn(msg.id, msg.content)}
                                aria-label="Copy response"
                              >
                                {copiedId === msg.id ? (
                                  <>
                                    <IconCheck size={13} />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <IconCopy size={13} />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>

                          {openDownFeedbackId === msg.id && (
                            <div
                              id={`feedback-panel-${msg.id}`}
                              className="feedback-inline-drawer"
                              role="region"
                              aria-label="Report accuracy issue"
                            >
                              <div className="feedback-chip-row">
                                {FEEDBACK_REASON_CHIPS.map((reason) => (
                                  <button
                                    key={reason}
                                    type="button"
                                    className={`feedback-reason-chip ${
                                      selectedFeedbackChip === reason ? 'selected' : ''
                                    }`}
                                    onClick={() => {
                                      setSelectedFeedbackChip(reason);
                                      if (!feedbackNoteDraft.trim()) {
                                        setFeedbackNoteDraft(reason);
                                      }
                                    }}
                                  >
                                    {reason}
                                  </button>
                                ))}
                              </div>
                              <div className="feedback-note-row">
                                <input
                                  id={`input-feedback-note-${msg.id}`}
                                  type="text"
                                  className="feedback-note-input"
                                  placeholder="Optional note (e.g., outdated policy or missing local exception)..."
                                  value={feedbackNoteDraft}
                                  onChange={(e) => setFeedbackNoteDraft(e.target.value)}
                                />
                                <button
                                  id={`btn-feedback-submit-${msg.id}`}
                                  type="button"
                                  className="btn-primary compact"
                                  onClick={() => {
                                    const reason = selectedFeedbackChip || undefined;
                                    const combined =
                                      feedbackNoteDraft.trim() ||
                                      selectedFeedbackChip ||
                                      'Flagged for policy review';
                                    onSubmitFeedback(msg.id, 'down', combined, reason);
                                    setOpenDownFeedbackId(null);
                                  }}
                                >
                                  Submit
                                </button>
                              </div>
                            </div>
                          )}

                          {msg.feedback === 'down' && msg.feedbackNote && openDownFeedbackId !== msg.id && (
                            <div className="feedback-recorded-note">
                              Feedback noted: <strong>{msg.feedbackNote}</strong>
                            </div>
                          )}
                        </div>
                      )}

                      {isLast &&
                        !msg.isStreaming &&
                        !isThinking &&
                        msg.followUpPrompts &&
                        msg.followUpPrompts.length > 0 && (
                          <div className="followup-strip">
                            {msg.followUpPrompts.slice(0, 2).map((fp, fIdx) => (
                              <button
                                key={fIdx}
                                id={`followup-${msg.id}-${fIdx}`}
                                type="button"
                                className="followup-chip"
                                onClick={() => onSendQuery(fp)}
                              >
                                {fp}
                              </button>
                            ))}
                          </div>
                        )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Elevated Floating Composer with Integrated Single Program Filter Dropdown */}
      <div className="composer-dock">
        <div className="composer-inner">
          <form className="composer-card" onSubmit={handleSubmit}>
            <textarea
              id="chat-query-input"
              ref={textareaRef}
              className="composer-textarea"
              rows={1}
              value={draft}
              onChange={handleDraftChange}
              onKeyDown={handleKeyDown}
              placeholder={`Ask ${branding.appName}...`}
              aria-label="Ask field policy question"
            />

            <div className="composer-footer-bar">
              <div className="composer-controls-left">
                <select
                  id="chat-category-select"
                  className="program-scope-select"
                  aria-label="Filter policy category scope"
                  value={categoryFilter}
                  onChange={(e) => onSelectCategoryFilter(e.target.value)}
                >
                  <option value="all">All Topics</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.shortLabel || cat.label}
                    </option>
                  ))}
                </select>

                <span className="composer-grounding-hint">
                  {effectiveOffline
                    ? 'Offline · Using saved guides'
                    : routingMode === 'local-only' || !cloudAiAvailable
                      ? 'Device only · Offline mode'
                      : 'Works online & offline'}
                </span>
              </div>

              {isThinking ? (
                <button
                  id="btn-stop-query"
                  type="button"
                  className="send-pill-btn stop-mode"
                  onClick={onStopGeneration}
                  aria-label="Stop generating response"
                >
                  <IconStop size={13} />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  id="btn-send-query"
                  type="submit"
                  className="send-pill-btn"
                  disabled={!draft.trim()}
                  aria-label="Send message"
                >
                  <span>Send</span>
                  <IconArrowUp size={15} />
                </button>
              )}
            </div>
          </form>

          {branding.footerDisclaimer && (
            <div className="composer-disclaimer">{branding.footerDisclaimer}</div>
          )}
        </div>
      </div>
    </main>
  );
};
