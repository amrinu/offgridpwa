import React, { useEffect } from 'react';
import { shardFileName } from '../storage/opfsVault';
import type { OpfsShardSample, PolicySection, TopicCategory } from '../types';
import { MarkdownView } from './MarkdownView';

interface PolicyReaderModalProps {
  section: PolicySection | null;
  onCloseSection: () => void;
  onAskAboutSection: (prompt: string) => void;
  opfsSample: OpfsShardSample | null;
  onCloseOpfsSample: () => void;
  fastPackSynced?: boolean;
  syncedShards?: number[];
  categories?: TopicCategory[];
  onSelectOpfsTarget?: (target: 'fast' | number) => void;
}

export const PolicyReaderModal: React.FC<PolicyReaderModalProps> = ({
  section,
  onCloseSection,
  onAskAboutSection,
  opfsSample,
  onCloseOpfsSample,
  fastPackSynced = false,
  syncedShards = [],
  categories = [],
  onSelectOpfsTarget,
}) => {
  useEffect(() => {
    if (!section && !opfsSample) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (section) onCloseSection();
        else if (opfsSample) onCloseOpfsSample();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [section, opfsSample, onCloseSection, onCloseOpfsSample]);

  if (section) {
    return (
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="policy-modal-title"
        onClick={onCloseSection}
      >
        <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div>
              <h2 id="policy-modal-title">{section.sectionTitle}</h2>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '6px' }}>
                <span className="starter-program-tag">
                  {section.documentCode} · {section.sectionCode}
                </span>
                {section.policyStatus === 'superseded' ? (
                  <span className="status-chip superseded">
                    SUPERSEDED{section.supersededBy ? ` BY ${section.supersededBy}` : ''}
                  </span>
                ) : (
                  <span className="status-chip ready">ACTIVE POLICY</span>
                )}
                {section.effectiveDate && (
                  <span className="starter-lang-tag">Effective: {section.effectiveDate}</span>
                )}
              </div>
            </div>
            <button
              id="btn-close-policy-modal"
              type="button"
              className="btn-secondary"
              onClick={onCloseSection}
            >
              Close
            </button>
          </div>

          <div className="modal-body">
            {section.policyStatus === 'superseded' && (
              <div className="error-note" style={{ marginBottom: '14px' }}>
                Replaced Policy: Replaced{section.supersededBy ? ` by ${section.supersededBy}` : ''}. Kept for reference only — not used in assistant answers.
              </div>
            )}

            {section.verbatimClauses && section.verbatimClauses.length > 0 && (
              <section
                className="policy-verbatim-box"
                id="policy-modal-verbatim-section"
                aria-label="Official Verbatim Policy Text"
              >
                <div className="policy-verbatim-head">
                  <span className="policy-verbatim-label">Official Policy Quote</span>
                  <span className="status-chip ready">EXACT WORDING</span>
                </div>
                {section.verbatimClauses.map((clause, idx) => (
                  <blockquote key={idx} className="policy-verbatim-quote">
                    &ldquo;{clause}&rdquo;
                  </blockquote>
                ))}
              </section>
            )}

            <MarkdownView markdown={section.fullMarkdown} />

            <h4
              style={{
                marginTop: '18px',
                marginBottom: '8px',
                fontSize: '0.88rem',
                color: 'var(--brand-soft-ink)',
              }}
            >
              Frontline Verification Checklist
            </h4>
            <ul>
              {section.fieldChecklist.map((item, idx) => (
                <li key={idx} style={{ marginBottom: '6px' }}>
                  {item}
                </li>
              ))}
            </ul>

            <div style={{ marginTop: '18px', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                id="btn-ask-from-modal"
                type="button"
                className="btn-primary"
                onClick={() => {
                  const q = `Summarize the key rules and exceptions under ${section.documentCode} (${section.sectionTitle}).`;
                  onCloseSection();
                  onAskAboutSection(q);
                }}
              >
                Ask About This Section
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (opfsSample) {
    return (
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="opfs-modal-title"
        onClick={onCloseOpfsSample}
      >
        <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div>
              <h2 id="opfs-modal-title">
                {opfsSample.fileName} ({(opfsSample.byteSize / 1_000_000).toFixed(2)} MB Saved on Device)
              </h2>
              <span className="setting-hint">
                Saved locally on this device · Available without internet
              </span>
            </div>
            <button
              id="btn-close-opfs-modal"
              type="button"
              className="btn-secondary"
              onClick={onCloseOpfsSample}
            >
              Close
            </button>
          </div>

          <div className="modal-body">
            {onSelectOpfsTarget && (fastPackSynced || syncedShards.length > 0) && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                  marginBottom: '12px',
                }}
                aria-label="Select OPFS file to inspect"
              >
                {fastPackSynced && (
                  <button
                    id="opfs-switch-fast"
                    type="button"
                    className={`filter-pill ${
                      opfsSample.fileName.startsWith('fast-pack') ? 'selected' : ''
                    }`}
                    onClick={() => onSelectOpfsTarget('fast')}
                  >
                    Quick Index
                  </button>
                )}
                {syncedShards.map((sid) => {
                  const fname = shardFileName(sid);
                  const isSel = opfsSample.fileName === fname;
                  const shortLabel = categories[sid]?.shortLabel || `Pack ${sid + 1}`;
                  return (
                    <button
                      key={sid}
                      id={`opfs-switch-s${sid}`}
                      type="button"
                      className={`filter-pill ${isSel ? 'selected' : ''}`}
                      onClick={() => onSelectOpfsTarget(sid)}
                    >
                      {shortLabel}
                    </button>
                  );
                })}
              </div>
            )}
            <p style={{ marginTop: 0, fontSize: '0.84rem', color: 'var(--ink-700)' }}>
              Preview of policy records saved on this device (opens anytime without internet):
            </p>
            {opfsSample.sampleRecords.map((rec) => (
              <div key={rec.recordId} className="opfs-record-item">
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.72rem',
                    color: 'var(--brand-soft-ink)',
                    fontWeight: 700,
                  }}
                >
                  {rec.recordId} · {rec.dateOrStatus} · {rec.sizeLabel}
                </div>
                <div style={{ fontWeight: 700, margin: '3px 0' }}>{rec.documentHeading}</div>
                <div style={{ color: 'var(--ink-700)' }}>{rec.summaryNote}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return null;
};
