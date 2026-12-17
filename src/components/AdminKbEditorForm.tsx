import React from 'react';
import type { PolicyDraftInput } from '../lib/documentParser';
import type { PolicySection, PolicyStatus, TopicCategory } from '../types';

interface AdminKbEditorFormProps {
  editingId: string | null;
  draft: PolicyDraftInput;
  categories: TopicCategory[];
  existingSections: PolicySection[];
  busy: boolean;
  onChangeDraft: React.Dispatch<React.SetStateAction<PolicyDraftInput>>;
  onCancel: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const AdminKbEditorForm: React.FC<AdminKbEditorFormProps> = ({
  editingId,
  draft,
  categories,
  existingSections,
  busy,
  onChangeDraft,
  onCancel,
  onSubmit,
}) => {
  const supersessionCandidates = existingSections.filter(
    (s) => s.id !== editingId && (s.policyStatus ?? 'active') === 'active'
  );
  const selectedSupersedes = draft.supersedes ?? [];

  const toggleSupersedeTarget = (sectionId: string) => {
    onChangeDraft((d) => {
      const cur = d.supersedes ?? [];
      const next = cur.includes(sectionId)
        ? cur.filter((id) => id !== sectionId)
        : [...cur, sectionId];
      return { ...d, supersedes: next };
    });
  };

  return (
    <form id="admin-kb-editor" className="admin-editor-box" onSubmit={onSubmit}>
      <div className="vault-section-header">
        <h3 id="kb-mgmt-heading" className="vault-section-title">
          {editingId ? 'Edit Policy Guide' : 'Add New Policy Guide'}
        </h3>
        <button type="button" className="btn-secondary compact" onClick={onCancel}>
          Cancel
        </button>
      </div>

      <div className="admin-editor-grid">
        <div className="setting-field">
          <label htmlFor="kb-input-category" className="setting-label">
            Topic Category
          </label>
          <select
            id="kb-input-category"
            className="setting-select"
            value={draft.category}
            onChange={(e) =>
              onChangeDraft((d) => ({
                ...d,
                category: e.target.value,
              }))
            }
          >
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.label}
              </option>
            ))}
          </select>
        </div>

        <div className="setting-field">
          <label htmlFor="kb-input-document-code" className="setting-label">
            Document / Reference Code
          </label>
          <input
            id="kb-input-document-code"
            type="text"
            className="setting-input"
            placeholder="e.g., POL-2026-10 or SOP-08"
            value={draft.documentCode}
            onChange={(e) => onChangeDraft((d) => ({ ...d, documentCode: e.target.value }))}
            required
          />
        </div>

        <div className="setting-field">
          <label htmlFor="kb-input-section-code" className="setting-label">
            Section Reference
          </label>
          <input
            id="kb-input-section-code"
            type="text"
            className="setting-input"
            placeholder="e.g., Sec. 4.2"
            value={draft.sectionCode}
            onChange={(e) => onChangeDraft((d) => ({ ...d, sectionCode: e.target.value }))}
          />
        </div>
      </div>

      <div className="setting-row-2col">
        <div className="setting-field">
          <label htmlFor="kb-input-effective-date" className="setting-label">
            Effective Date (YYYY-MM-DD)
          </label>
          <input
            id="kb-input-effective-date"
            type="date"
            className="setting-input"
            value={draft.effectiveDate || new Date().toISOString().slice(0, 10)}
            onChange={(e) => onChangeDraft((d) => ({ ...d, effectiveDate: e.target.value }))}
          />
        </div>

        <div className="setting-field">
          <label htmlFor="kb-input-policy-status" className="setting-label">
            Policy Lifecycle Status
          </label>
          <select
            id="kb-input-policy-status"
            className="setting-select"
            value={draft.policyStatus ?? 'active'}
            onChange={(e) =>
              onChangeDraft((d) => ({
                ...d,
                policyStatus: e.target.value as PolicyStatus,
              }))
            }
          >
            <option value="active">Active (Used in assistant answers)</option>
            <option value="draft">Draft (Hidden until published)</option>
            <option value="superseded">Superseded (Kept for reference only)</option>
          </select>
        </div>
      </div>

      <div className="setting-field">
        <label htmlFor="kb-input-title" className="setting-label">
          Policy Title
        </label>
        <input
          id="kb-input-title"
          type="text"
          className="setting-input"
          placeholder="e.g., Remote Site Emergency Equipment Procurement Protocol"
          value={draft.sectionTitle}
          onChange={(e) => onChangeDraft((d) => ({ ...d, sectionTitle: e.target.value }))}
          required
        />
      </div>

      <div className="setting-field">
        <label htmlFor="kb-input-summary" className="setting-label">
          Summary
        </label>
        <textarea
          id="kb-input-summary"
          className="admin-textarea"
          placeholder="Concise summary of who this applies to, key limits, deadlines, and conditions..."
          value={draft.summary}
          onChange={(e) => onChangeDraft((d) => ({ ...d, summary: e.target.value }))}
          required
        />
      </div>

      <div className="setting-field">
        <label htmlFor="kb-input-verbatim" className="setting-label">
          Official Policy Quote (Exact Wording, 1 per line)
        </label>
        <textarea
          id="kb-input-verbatim"
          className="admin-textarea"
          placeholder="Exact unmodified policy clause displayed word-for-word to staff..."
          value={draft.verbatimClauses || ''}
          onChange={(e) => onChangeDraft((d) => ({ ...d, verbatimClauses: e.target.value }))}
        />
      </div>

      <div className="setting-row-2col">
        <div className="setting-field">
          <label htmlFor="kb-input-rules" className="setting-label">
            Key Controlling Rules (1 per line)
          </label>
          <textarea
            id="kb-input-rules"
            className="admin-textarea"
            placeholder={
              'Maximum approval limit is USD 2,500 per regional site.\nSubmit written receipts within 15 calendar days.'
            }
            value={draft.keyRules}
            onChange={(e) => onChangeDraft((d) => ({ ...d, keyRules: e.target.value }))}
          />
        </div>

        <div className="setting-field">
          <label htmlFor="kb-input-keywords" className="setting-label">
            Search Keywords (comma-separated, any language)
          </label>
          <textarea
            id="kb-input-keywords"
            className="admin-textarea"
            placeholder="procurement, emergency, approval, 2500, receipts, compliance"
            value={draft.searchKeywords}
            onChange={(e) => onChangeDraft((d) => ({ ...d, searchKeywords: e.target.value }))}
          />
        </div>
      </div>

      {supersessionCandidates.length > 0 && (
        <div className="setting-field">
          <span className="setting-label">
            Replaces Older Policy Guide(s) (Automatically Excludes Replaced Policy from Answers)
          </span>
          <div className="supersedes-picker-list" id="kb-supersedes-list">
            {supersessionCandidates.map((cand) => {
              const checked = selectedSupersedes.includes(cand.id);
              return (
                <label
                  key={cand.id}
                  className={`supersedes-option ${checked ? 'checked' : ''}`}
                >
                  <input
                    id={`kb-supersede-opt-${cand.id}`}
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSupersedeTarget(cand.id)}
                  />
                  <span className="supersedes-option-code">{cand.documentCode}</span>
                  <span className="supersedes-option-title">{cand.sectionTitle}</span>
                </label>
              );
            })}
          </div>
          <span className="setting-hint">
            Publishing will mark checked policies as <strong>SUPERSEDED</strong> so the assistant
            never cites outdated rules, while keeping them archived for audit reference.
          </span>
        </div>
      )}

      <div className="setting-field">
        <label htmlFor="kb-input-markdown" className="setting-label">
          Full Policy Text (Markdown, shown when users click to read the full guide)
        </label>
        <textarea
          id="kb-input-markdown"
          className="admin-textarea mono"
          placeholder="### Full Policy Text..."
          value={draft.fullMarkdown}
          onChange={(e) => onChangeDraft((d) => ({ ...d, fullMarkdown: e.target.value }))}
        />
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <button id="btn-save-kb-section" type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving...' : editingId ? 'Save Changes' : 'Publish Policy Guide'}
        </button>
      </div>
    </form>
  );
};
