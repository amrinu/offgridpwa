import React, { useMemo, useState } from 'react';
import {
  getCategoryShortLabel,
  isPolicySectionActiveForRag,
  slugifyCategoryId,
} from '../data/knowledgePack';
import {
  buildPolicyMarkdownExport,
  buildPolicySectionExport,
  parseUploadedKbFile,
  type ParsedKbDocumentPreview,
  type PolicyDraftInput,
} from '../lib/documentParser';
import type { AdminConsoleState, PolicySection, TopicCategory, TopicCategoryId } from '../types';
import { AdminKbEditorForm } from './AdminKbEditorForm';
import { IconDownload, IconFileText, IconPlus, IconSparkle, IconTrash, IconUpload } from './Icons';

interface AdminKbTabProps {
  adminState: AdminConsoleState;
  effectiveOffline: boolean;
  busy: boolean;
  canEditKb?: boolean;
  canDestructiveReset?: boolean;
  onCreateSection: (draft: PolicyDraftInput) => Promise<void>;
  onUpdateSection: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteSection: (id: string) => Promise<void>;
  onSaveCategories: (categories: TopicCategory[]) => Promise<void>;
  onResetKb: () => Promise<void>;
  onExportBackup: () => Promise<void>;
  onImportBackup: (payload: Record<string, unknown>) => Promise<void>;
  onOpenPolicyPreview: (sectionId: string) => void;
  onNotify: (msg: string) => void;
}

function triggerMarkdownDownload(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const AdminKbTab: React.FC<AdminKbTabProps> = ({
  adminState,
  effectiveOffline,
  busy,
  canEditKb = true,
  canDestructiveReset = true,
  onCreateSection,
  onUpdateSection,
  onDeleteSection,
  onSaveCategories,
  onResetKb,
  onExportBackup,
  onImportBackup,
  onOpenPolicyPreview,
  onNotify,
}) => {
  const categories = adminState.categories;
  const defaultCategoryId = categories[0]?.id || 'governance-core';

  const makeEmptyDraft = (): PolicyDraftInput => ({
    category: defaultCategoryId,
    documentCode: '',
    sectionCode: 'Sec. 1',
    sectionTitle: '',
    effectiveDate: new Date().toISOString().slice(0, 10),
    policyStatus: 'active',
    supersedes: [],
    verbatimClauses: '',
    summary: '',
    keyRules: '',
    searchKeywords: '',
    fullMarkdown: '',
  });

  const [catFilter, setCatFilter] = useState<TopicCategoryId>('all');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'superseded' | 'muted' | 'custom'
  >('all');
  const [ingestMode, setIngestMode] = useState<'ai-ocr' | 'local'>('ai-ocr');
  const [searchText, setSearchText] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PolicyDraftInput>(makeEmptyDraft);
  const [isDragging, setIsDragging] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [stagedDocs, setStagedDocs] = useState<ParsedKbDocumentPreview[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Category manager state
  const [catManagerOpen, setCatManagerOpen] = useState(false);
  const [newCatLabel, setNewCatLabel] = useState('');
  const [newCatShort, setNewCatShort] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  const filteredSections = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return adminState.sections.filter((sec) => {
      if (catFilter !== 'all' && sec.category !== catFilter) return false;
      const isSuperseded = sec.policyStatus === 'superseded';
      const isActive = isPolicySectionActiveForRag(sec);
      if (statusFilter === 'active' && !isActive) return false;
      if (statusFilter === 'superseded' && !isSuperseded) return false;
      if (statusFilter === 'muted' && (isActive || isSuperseded)) return false;
      if (statusFilter === 'custom' && !sec.isCustom) return false;
      if (!q) return true;
      return (
        sec.sectionTitle.toLowerCase().includes(q) ||
        sec.documentCode.toLowerCase().includes(q) ||
        sec.summary.toLowerCase().includes(q) ||
        (sec.supersededBy || '').toLowerCase().includes(q) ||
        sec.searchKeywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [adminState.sections, catFilter, statusFilter, searchText]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploadError(null);
    setExtracting(true);
    try {
      const parsed: ParsedKbDocumentPreview[] = [];
      for (const f of files.slice(0, 8)) {
        const res = await parseUploadedKbFile(f, {
          mode: ingestMode,
          offline: effectiveOffline,
          categories,
        });
        parsed.push(res);
      }
      if (parsed.length === 1 && stagedDocs.length === 0) {
        setEditingId(null);
        setDraft(parsed[0].draft);
        setEditorOpen(true);
        setStagedDocs(parsed);
        onNotify(
          `Extracted "${parsed[0].fileName}": review below, download Markdown, or publish.`
        );
      } else {
        setStagedDocs((prev) => [...parsed, ...prev]);
        onNotify(`Ready to review ${parsed.length} uploaded document(s).`);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to parse uploaded file(s).');
    } finally {
      setExtracting(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handlePublishStagedOne = async (item: ParsedKbDocumentPreview) => {
    await onCreateSection(item.draft);
    setStagedDocs((prev) => prev.filter((d) => d.id !== item.id));
    setEditorOpen(false);
    onNotify(`Published "${item.draft.sectionTitle}" for online and offline answers.`);
  };

  const handlePublishAllStaged = async () => {
    for (const item of stagedDocs) {
      await onCreateSection(item.draft);
    }
    const count = stagedDocs.length;
    setStagedDocs([]);
    setEditorOpen(false);
    onNotify(`Published ${count} policy document(s) for online and offline answers.`);
  };

  const handleDownloadStagedMarkdown = (item: ParsedKbDocumentPreview) => {
    const md = buildPolicyMarkdownExport({
      documentCode: item.draft.documentCode || 'POLICY-DOC',
      sectionCode: item.draft.sectionCode || 'Sec. 1',
      sectionTitle: item.draft.sectionTitle || item.fileName,
      category: item.draft.category,
      effectiveDate: item.draft.effectiveDate,
      policyStatus: item.draft.policyStatus ?? 'active',
      summary: item.draft.summary,
      keyRules: item.draft.keyRules.split('\n').filter(Boolean),
      verbatimClauses: (item.draft.verbatimClauses || '').split('\n').filter(Boolean),
      fullMarkdown: item.draft.fullMarkdown,
    });
    const base = item.fileName.replace(/\.[^.]+$/, '').replace(/[^a-z0-9-_]+/gi, '-');
    triggerMarkdownDownload(`${base || 'policy'}-clean.md`, md);
    onNotify(`Exported clean Markdown artifact (${base || 'policy'}-clean.md).`);
  };

  const handleDownloadSectionMarkdown = (sec: PolicySection) => {
    const { fileName, markdown } = buildPolicySectionExport(sec);
    triggerMarkdownDownload(fileName, markdown);
    onNotify(`Downloaded clean Markdown: ${fileName}`);
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      await onImportBackup(parsed);
      onNotify(`Imported Admin Backup snapshot from "${file.name}".`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Invalid backup JSON file.');
    }
  };

  const openNewEditor = () => {
    setEditingId(null);
    setDraft(makeEmptyDraft());
    setEditorOpen(true);
  };

  const openEditSection = (sec: PolicySection) => {
    setEditingId(sec.id);
    setDraft({
      category: sec.category,
      documentCode: sec.documentCode,
      sectionCode: sec.sectionCode,
      sectionTitle: sec.sectionTitle,
      effectiveDate: sec.effectiveDate,
      policyStatus: sec.policyStatus ?? 'active',
      supersedes: sec.supersedes ? [...sec.supersedes] : [],
      verbatimClauses: (sec.verbatimClauses || []).join('\n'),
      summary: sec.summary,
      keyRules: sec.keyRules.join('\n'),
      searchKeywords: sec.searchKeywords.join(', '),
      fullMarkdown: sec.fullMarkdown,
    });
    setEditorOpen(true);
  };

  const handleSubmitEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.sectionTitle.trim() && !draft.summary.trim()) return;
    const supersededCount = (draft.supersedes ?? []).length;
    if (editingId) {
      await onUpdateSection(editingId, {
        category: draft.category,
        documentCode: draft.documentCode,
        sectionCode: draft.sectionCode,
        sectionTitle: draft.sectionTitle,
        effectiveDate: draft.effectiveDate,
        policyStatus: draft.policyStatus ?? 'active',
        supersedes: draft.supersedes ?? [],
        verbatimClauses: draft.verbatimClauses ?? '',
        summary: draft.summary,
        keyRules: draft.keyRules,
        searchKeywords: draft.searchKeywords,
        fullMarkdown: draft.fullMarkdown,
      });
      onNotify(
        supersededCount > 0
          ? `Updated policy and marked ${supersededCount} older policy(ies) as replaced.`
          : 'Saved policy updates for online and offline answers.'
      );
    } else {
      await onCreateSection(draft);
      setStagedDocs([]);
      onNotify(
        supersededCount > 0
          ? `Published new policy and replaced ${supersededCount} older policy(ies).`
          : 'Published new policy for online and offline answers.'
      );
    }
    setEditorOpen(false);
    setEditingId(null);
    setDraft(makeEmptyDraft());
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newCatLabel.trim();
    if (!label) return;
    const id = slugifyCategoryId(label);
    if (!id || categories.some((c) => c.id === id)) {
      onNotify('A category with that name already exists.');
      return;
    }
    const next: TopicCategory[] = [
      ...categories,
      {
        id,
        label,
        shortLabel: (newCatShort.trim() || label).slice(0, 24),
        description: newCatDesc.trim(),
        keywords: [id],
      },
    ];
    await onSaveCategories(next);
    setNewCatLabel('');
    setNewCatShort('');
    setNewCatDesc('');
  };

  const handleRemoveCategory = async (id: string) => {
    if (categories.length <= 1) {
      onNotify('At least one topic category must remain.');
      return;
    }
    const next = categories.filter((c) => c.id !== id);
    await onSaveCategories(next);
    if (catFilter === id) setCatFilter('all');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Multi-File Drag-and-Drop Document Ingestion Dropzone */}
      <section
        id="kb-dropzone"
        className={`kb-dropzone ${isDragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        aria-label="Upload Knowledge Base documents"
      >
        <div className="kb-dropzone-top-row">
          <div className="kb-dropzone-copy">
            <div className="kb-dropzone-icon">
              <IconUpload size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="kb-dropzone-title">
                {extracting
                  ? ingestMode === 'ai-ocr'
                    ? 'Reading PDF, tables & diagrams...'
                    : 'Reading document text and policy rules...'
                  : 'Drop policy PDFs, scanned images, Markdown, CSV, or JSON files here'}
              </div>
              <div className="kb-dropzone-sub">
                Extracts text, tables, and official clauses automatically and updates both online
                and offline answers right away.
              </div>
            </div>
          </div>

          <div className="admin-action-group">
            <label id="btn-upload-kb-file" className="btn-primary compact file-upload-label">
              <IconUpload size={14} />
              <span>Upload Files</span>
              <input
                id="input-kb-file-upload"
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,.md,.txt,.csv,.json,application/pdf,image/png,image/jpeg,image/webp,text/markdown,text/plain,text/csv,application/json"
                className="sr-only"
                onChange={(e) => {
                  if (e.target.files) void handleFilesSelected(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              id="btn-new-kb-section"
              type="button"
              className="btn-secondary compact"
              onClick={openNewEditor}
            >
              <IconPlus size={14} />
              <span>Write Manually</span>
            </button>
          </div>
        </div>

        <div className="kb-ingest-mode-bar" role="group" aria-label="Document reader mode">
          <span className="kb-ingest-mode-label">Document Reader:</span>
          <button
            id="btn-ingest-mode-ai"
            type="button"
            className={`filter-pill ${ingestMode === 'ai-ocr' ? 'selected' : ''}`}
            aria-pressed={ingestMode === 'ai-ocr'}
            onClick={() => setIngestMode('ai-ocr')}
            title="Best for scanned PDFs, photos, tables, and diagrams (when cloud AI is configured)"
          >
            <IconSparkle size={12} />
            <span>Smart Scan (AI)</span>
          </button>
          <button
            id="btn-ingest-mode-local"
            type="button"
            className={`filter-pill ${ingestMode === 'local' ? 'selected' : ''}`}
            aria-pressed={ingestMode === 'local'}
            onClick={() => setIngestMode('local')}
            title="Fast local parser for digital PDFs, Markdown, CSV, and plain text files"
          >
            <IconFileText size={12} />
            <span>Quick Local Read</span>
          </button>
        </div>
      </section>

      {uploadError && <div className="error-note">{uploadError}</div>}

      {/* Staged Document Extraction Preview Cards */}
      {stagedDocs.length > 0 && (
        <section className="admin-panel-card" id="kb-staged-preview-panel">
          <div className="vault-section-header">
            <h3 className="vault-section-title">Ready to Review ({stagedDocs.length})</h3>
            <div className="admin-action-group">
              {stagedDocs.length > 1 && (
                <button
                  id="btn-publish-all-staged"
                  type="button"
                  className="btn-primary compact"
                  disabled={busy}
                  onClick={() => void handlePublishAllStaged()}
                >
                  Publish All ({stagedDocs.length})
                </button>
              )}
              <button
                type="button"
                className="btn-secondary compact"
                onClick={() => setStagedDocs([])}
              >
                Clear Queue
              </button>
            </div>
          </div>

          <div className="staged-uploads-list">
            {stagedDocs.map((item) => (
              <div key={item.id} className="staged-upload-item" data-staged-file={item.fileName}>
                <div className="staged-upload-head">
                  <div className="admin-kb-meta" style={{ marginBottom: 0 }}>
                    <span className="status-chip ready">{item.fileType.toUpperCase()}</span>
                    {item.conversionMethod === 'ai-multimodal' ? (
                      <span className="status-chip instant">SMART SCAN</span>
                    ) : (
                      <span className="status-chip busy">QUICK READ</span>
                    )}
                    <span className="sop-item-code">
                      <IconFileText size={12} /> {item.fileName} (
                      {(item.sizeBytes / 1024).toFixed(1)} KB
                      {item.pageCount ? ` · ${item.pageCount}p` : ''})
                    </span>
                    <span className="starter-program-tag">
                      {getCategoryShortLabel(item.draft.category, categories)}
                    </span>
                  </div>
                  <div className="admin-action-group">
                    <button
                      id={`btn-download-staged-md-${item.id}`}
                      type="button"
                      className="btn-secondary compact"
                      onClick={() => handleDownloadStagedMarkdown(item)}
                    >
                      <IconDownload size={13} />
                      <span>Download .md</span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact"
                      onClick={() => {
                        setEditingId(null);
                        setDraft(item.draft);
                        setEditorOpen(true);
                      }}
                    >
                      Edit Details
                    </button>
                    <button
                      id={`btn-publish-staged-${item.id}`}
                      type="button"
                      className="btn-primary compact"
                      disabled={busy}
                      onClick={() => void handlePublishStagedOne(item)}
                    >
                      Publish Guide
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  {item.draft.sectionTitle
                    .toLowerCase()
                    .startsWith(item.draft.documentCode.toLowerCase())
                    ? item.draft.sectionTitle
                    : `${item.draft.documentCode}: ${item.draft.sectionTitle}`}
                </div>
                <div style={{ fontSize: '0.79rem', color: 'var(--ink-muted)' }}>
                  {item.draft.summary}
                </div>
                {item.diagramNotes && item.diagramNotes.length > 0 && (
                  <div className="staged-diagram-notes">
                    <strong>Diagram / Flowchart Notes Extracted:</strong>{' '}
                    {item.diagramNotes.join(' · ')}
                  </div>
                )}
                {item.warnings.map((w, i) => (
                  <div key={i} className="error-note">
                    {w}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Rich Policy Editor Form */}
      {editorOpen && (
        <AdminKbEditorForm
          editingId={editingId}
          draft={draft}
          categories={categories}
          existingSections={adminState.sections}
          busy={busy}
          onChangeDraft={setDraft}
          onCancel={() => setEditorOpen(false)}
          onSubmit={handleSubmitEditor}
        />
      )}

      {/* Dynamic Topic Category Manager (Collapsible) */}
      {catManagerOpen && (
        <section className="admin-panel-card" id="admin-categories-manager">
          <div className="vault-section-header">
            <div>
              <h3 className="vault-section-title">Manage Topic Categories ({categories.length})</h3>
              <span className="setting-hint">
                Define the policy domains for your organization (used across Chat filters, Admin
                uploads, and Analytics).
              </span>
            </div>
            <button
              type="button"
              className="btn-secondary compact"
              onClick={() => setCatManagerOpen(false)}
            >
              Done
            </button>
          </div>

          <div className="admin-category-chip-list">
            {categories.map((cat) => (
              <div key={cat.id} className="status-chip instant admin-category-chip">
                <span className="admin-category-chip-label">
                  <strong>{cat.shortLabel}</strong> ({cat.label})
                </span>
                {categories.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove category ${cat.label}`}
                    className="icon-btn cat-remove-btn"
                    disabled={busy}
                    onClick={() => void handleRemoveCategory(cat.id)}
                  >
                    <IconTrash size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={(e) => void handleAddCategory(e)} className="setting-row-2col" style={{ alignItems: 'end' }}>
            <div className="setting-field">
              <label htmlFor="cat-input-label" className="setting-label">
                New Category Name
              </label>
              <input
                id="cat-input-label"
                type="text"
                className="setting-input"
                placeholder="e.g., Clinical Protocols or HR Policies"
                value={newCatLabel}
                onChange={(e) => setNewCatLabel(e.target.value)}
                required
              />
            </div>
            <div className="setting-field">
              <label htmlFor="cat-input-short" className="setting-label">
                Short Label (Filter Pill)
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  id="cat-input-short"
                  type="text"
                  className="setting-input"
                  placeholder="e.g., Clinical"
                  value={newCatShort}
                  onChange={(e) => setNewCatShort(e.target.value)}
                />
                <button
                  id="btn-add-category"
                  type="submit"
                  className="btn-primary compact"
                  disabled={busy}
                >
                  <IconPlus size={13} />
                  <span>Add</span>
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Searchable & Filterable Document Library */}
      <section className="admin-panel-card" aria-labelledby="kb-library-heading">
        <h3 id="kb-library-heading" className="sr-only">
          Policy Document Library
        </h3>
        <div className="admin-toolbar">
          <div className="admin-search-group">
            <input
              id="admin-kb-search"
              type="search"
              className="setting-input"
              placeholder="Search policy codes, titles, rules, or keywords..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
            <select
              id="admin-kb-status-filter"
              className="setting-select"
              style={{ maxWidth: '165px' }}
              aria-label="Filter documents by status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as 'all' | 'active' | 'superseded' | 'muted' | 'custom'
                )
              }
            >
              <option value="all">All Status</option>
              <option value="active">Active Only</option>
              <option value="superseded">Replaced / Superseded</option>
              <option value="muted">Hidden / Draft</option>
              <option value="custom">Custom Uploads</option>
            </select>
          </div>

          <div className="admin-action-group">
            <button
              id="btn-manage-categories"
              type="button"
              className="btn-secondary compact"
              disabled={!canEditKb}
              onClick={() => setCatManagerOpen((v) => !v)}
            >
              Categories ({categories.length})
            </button>

            <button
              id="btn-export-backup"
              type="button"
              className="btn-secondary compact"
              onClick={() => void onExportBackup()}
            >
              <IconDownload size={14} />
              <span>Export Backup</span>
            </button>

            {canDestructiveReset && (
              <>
                <label className="btn-secondary compact file-upload-label">
                  <IconUpload size={14} />
                  <span>Import Backup</span>
                  <input
                    id="input-import-backup"
                    type="file"
                    accept=".json,application/json"
                    className="sr-only"
                    onChange={handleImportBackupFile}
                  />
                </label>

                <button
                  id="btn-reset-kb"
                  type="button"
                  className="btn-secondary compact"
                  disabled={busy}
                  onClick={() => void onResetKb()}
                >
                  Reset Starter Pack
                </button>
              </>
            )}
          </div>
        </div>

        <div className="program-filter-strip" role="tablist" aria-label="Filter KB by category">
          <button
            type="button"
            role="tab"
            aria-selected={catFilter === 'all'}
            className={`filter-pill ${catFilter === 'all' ? 'selected' : ''}`}
            onClick={() => setCatFilter('all')}
          >
            All Topics
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={catFilter === cat.id}
              className={`filter-pill ${catFilter === cat.id ? 'selected' : ''}`}
              onClick={() => setCatFilter(cat.id)}
            >
              {cat.shortLabel}
            </button>
          ))}
        </div>

        <div className="admin-kb-list" id="admin-kb-list">
          {filteredSections.length === 0 ? (
            <div className="vault-desc" style={{ padding: '16px 4px' }}>
              No policy guides match the active filter.
            </div>
          ) : (
            filteredSections.map((sec) => {
              const isEnabled = sec.enabled !== false;
              const isSuperseded = sec.policyStatus === 'superseded';
              const isDraft = sec.policyStatus === 'draft';
              const isActiveRag = isPolicySectionActiveForRag(sec);
              return (
                <article
                  key={sec.id}
                  className={`admin-kb-item ${!isActiveRag ? 'muted' : ''} ${
                    isSuperseded ? 'superseded-row' : ''
                  }`}
                  data-section-id={sec.id}
                  data-policy-status={sec.policyStatus ?? 'active'}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h4 className="admin-kb-title">{sec.sectionTitle}</h4>
                    <div className="admin-kb-meta">
                      <span className="starter-program-tag">
                        {getCategoryShortLabel(sec.category, categories)}
                      </span>
                      <span className="sop-item-code">
                        {sec.documentCode} · {sec.sectionCode}
                      </span>
                      {sec.effectiveDate && (
                        <span className="starter-lang-tag">{sec.effectiveDate}</span>
                      )}
                      {isSuperseded ? (
                        <span className="status-chip superseded">
                          SUPERSEDED{sec.supersededBy ? ` BY ${sec.supersededBy}` : ''}
                        </span>
                      ) : isDraft ? (
                        <span className="status-chip busy">DRAFT</span>
                      ) : isEnabled ? (
                        <span className="status-chip ready">ACTIVE</span>
                      ) : (
                        <span className="status-chip busy">MUTED</span>
                      )}
                      {sec.isCustom && <span className="status-chip instant">CUSTOM</span>}
                    </div>
                    <p className="admin-kb-summary">{sec.summary}</p>
                  </div>

                  <div className="admin-kb-actions">
                    <button
                      id={`btn-download-md-${sec.id}`}
                      type="button"
                      className="btn-secondary compact"
                      onClick={() => handleDownloadSectionMarkdown(sec)}
                      title="Download clean repository-ready Markdown"
                    >
                      <IconDownload size={12} />
                      <span>.md</span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact"
                      onClick={() => onOpenPolicyPreview(sec.id)}
                    >
                      Read
                    </button>
                    <button
                      type="button"
                      className="btn-secondary compact"
                      onClick={() => openEditSection(sec)}
                    >
                      Edit
                    </button>
                    {!isSuperseded && (
                      <button
                        id={`btn-toggle-kb-${sec.id}`}
                        type="button"
                        className="btn-secondary compact"
                        disabled={busy}
                        onClick={() => void onUpdateSection(sec.id, { enabled: !isEnabled })}
                      >
                        {isEnabled ? 'Mute' : 'Enable'}
                      </button>
                    )}
                    {sec.isCustom && (
                      <button
                        id={`btn-delete-kb-${sec.id}`}
                        type="button"
                        className="btn-danger-ghost"
                        disabled={busy}
                        onClick={() => void onDeleteSection(sec.id)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
};
