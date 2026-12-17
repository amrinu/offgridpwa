import {
  DEFAULT_TOPIC_CATEGORIES,
  getCategoryLabel,
  isPolicySectionActiveForRag,
  STARTER_KNOWLEDGE_PACK,
  STARTER_POLICY_SECTIONS,
} from '../data/knowledgePack';
import {
  DEFAULT_FAST_PACK_BYTES,
  DEFAULT_TOTAL_VAULT_BYTES,
  DEFAULT_SHARD_COUNT,
  writeKbOverlayToOpfs,
} from './opfsVault';
import {
  createDefaultBrandingConfig,
  loadCachedBranding,
  saveCachedBranding,
} from '../lib/brandTheme';
import {
  parseTextToPolicyDraft,
  type PolicyDraftInput,
} from '../lib/documentParser';
import type {
  AdminAuditLogEntry,
  AdminBackupPayload,
  AdminConsoleState,
  AdminGovernanceConfig,
  AdminRole,
  AdminUserRecord,
  BrandingConfig,
  PolicySection,
  StorageBackendKind,
  TopicCategory,
} from '../types';
import {
  broadcastPwaUpdateSignal,
  saveAppliedBrandingMeta,
  saveAppliedKbMeta,
} from './pwaUpdater';
import { getAuthSnapshot, inspectApiAuthFailure } from '../auth/session';

async function checkAuthFailure(res: Response): Promise<boolean> {
  if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
    await inspectApiAuthFailure(res);
    return true;
  }
  if (res.status === 403) {
    const err = (await res.json().catch(() => ({}))) as {
      message?: string;
      error?: string;
      reason?: string;
    };
    throw new Error(
      err.message || err.reason || err.error || 'You do not have permission for this action.'
    );
  }
  return false;
}

export type { PolicyDraftInput };

const ADMIN_LOCAL_CACHE_KEY = 'offgridpwa_admin_state_v1';

export function buildFallbackAdminState(): AdminConsoleState {
  const cachedBranding = loadCachedBranding();
  try {
    const raw = localStorage.getItem(ADMIN_LOCAL_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AdminConsoleState;
      if (
        parsed &&
        Array.isArray(parsed.sections) &&
        parsed.sections.length > 0 &&
        parsed.config &&
        parsed.auth
      ) {
        const mergedBrand = parsed.branding
          ? {
              ...createDefaultBrandingConfig(),
              ...parsed.branding,
            }
          : cachedBranding;
        const currentUserEmail =
          getAuthSnapshot().session?.user?.email?.trim().toLowerCase() || null;
        const cachedEmail = parsed.auth.operatorEmail?.trim().toLowerCase() || null;
        const sameUser =
          Boolean(currentUserEmail && cachedEmail && currentUserEmail === cachedEmail) ||
          parsed.auth.authMode === 'bypass-prepared';
        const safeAuth = sameUser
          ? parsed.auth
          : {
              ...parsed.auth,
              authenticated: false,
              canAccessAdmin: false,
              loginRequired: true,
              operatorEmail: currentUserEmail,
            };
        return {
          ...parsed,
          auth: safeAuth,
          branding: mergedBrand,
          categories:
            Array.isArray(parsed.categories) && parsed.categories.length > 0
              ? parsed.categories
              : DEFAULT_TOPIC_CATEGORIES,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }

  const sections: PolicySection[] = STARTER_POLICY_SECTIONS.map((s) => ({
    ...s,
    policyStatus: s.policyStatus ?? 'active',
    enabled: s.enabled !== false,
    isCustom: false,
  }));

  return {
    auth: {
      authenticated: false,
      canAccessAdmin: false,
      loginRequired: true,
      authMode: 'db-rbac',
      role: 'auditor',
      operatorEmail: getAuthSnapshot().session?.user?.email || null,
      preparedProviders: [
        'PostgreSQL Role-Based Access Control (admin_users)',
        'OpenID Connect / OAuth 2.0 Verified Email',
        'Google Cloud Identity-Aware Proxy (IAP)',
      ],
      rbacMatrix: [
        {
          role: 'super_admin',
          label: 'Super Admin',
          permissions:
            'Full access: manage policy guides, categories, branding, assistant rules, updates, feedback, backups, and assign or remove admins.',
        },
        {
          role: 'editor',
          label: 'Policy Editor',
          permissions:
            'Upload, edit, and replace policy guides, review reported answers, and export usage logs.',
        },
        {
          role: 'auditor',
          label: 'Auditor (Read-Only)',
          permissions:
            'View policies, questions, model answers, feedback logs, and activity history without making changes.',
        },
      ],
    },
    config: {
      corpusVersion: STARTER_KNOWLEDGE_PACK.packVersion,
      organizationBanner: cachedBranding.broadcastBanner || '',
      defaultRoutingMode: 'hybrid-auto',
      guardrailMode: 'warm-smart-pivot',
      offTopicTokenCap: 75,
      allowedDomainTags: DEFAULT_TOPIC_CATEGORIES.map((c) => c.label),
      customPersonaNote: '',
      updatedAt: new Date().toISOString(),
    },
    branding: cachedBranding,
    categories: DEFAULT_TOPIC_CATEGORIES,
    sections,
    stats: {
      totalSections: sections.length,
      enabledSections: sections.filter(isPolicySectionActiveForRag).length,
      supersededSections: sections.filter((s) => s.policyStatus === 'superseded').length,
      customSections: 0,
      fastPackBytes: DEFAULT_FAST_PACK_BYTES,
      totalVaultShardBytes: DEFAULT_TOTAL_VAULT_BYTES,
      shardCount: DEFAULT_SHARD_COUNT,
    },
  };
}

export function persistAdminStateLocally(
  state: AdminConsoleState,
  broadcast = false,
  plane: 'kb' | 'branding' = 'kb'
): AdminConsoleState {
  const normalizedBranding = state.branding
    ? { ...createDefaultBrandingConfig(), ...state.branding }
    : loadCachedBranding();
  const normalizedCategories =
    Array.isArray(state.categories) && state.categories.length > 0
      ? state.categories
      : DEFAULT_TOPIC_CATEGORIES;

  const normalized: AdminConsoleState = {
    ...state,
    branding: normalizedBranding,
    categories: normalizedCategories,
    stats: {
      ...state.stats,
      totalSections: state.sections.length,
      enabledSections: state.sections.filter(isPolicySectionActiveForRag).length,
      supersededSections: state.sections.filter((s) => s.policyStatus === 'superseded').length,
      customSections: state.sections.filter((s) => Boolean(s.isCustom)).length,
    },
  };

  try {
    localStorage.setItem(ADMIN_LOCAL_CACHE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota errors
  }

  saveCachedBranding(normalizedBranding);

  if (typeof normalized.kbRevision === 'number') {
    saveAppliedKbMeta(normalized.kbRevision, normalized.kbHash || '');
  }
  if (typeof normalized.brandingRevision === 'number') {
    saveAppliedBrandingMeta(normalized.brandingRevision, normalized.brandingHash || '');
  }

  void writeKbOverlayToOpfs({
    kbRevision: normalized.kbRevision ?? 1,
    kbHash: normalized.kbHash ?? '',
    brandingRevision: normalized.brandingRevision ?? normalizedBranding.revision,
    branding: normalizedBranding,
    categories: normalizedCategories,
    config: normalized.config,
    sections: normalized.sections,
  });

  if (broadcast) {
    broadcastPwaUpdateSignal({
      plane,
      revision: normalized.kbRevision ?? 1,
      brandingRevision: normalized.brandingRevision ?? normalizedBranding.revision,
      hash: normalized.kbHash ?? '',
    });
  }
  return normalized;
}

export async function fetchAdminState(): Promise<AdminConsoleState> {
  const localFallback = buildFallbackAdminState();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return localFallback;
  }
  try {
    const res = await fetch('/api/workspace/state', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.headers.get('x-goog-iap-generated-response')) {
      await inspectApiAuthFailure(res);
      return localFallback;
    }
    if (res.ok && !res.redirected && !res.headers.get('x-goog-iap-generated-response')) {
      const swCacheTag = res.headers.get('x-offgridpwa-sw-cache');
      if (swCacheTag === 'offline-stub') {
        return localFallback;
      }
      const data = (await res.json()) as AdminConsoleState;
      if (data && Array.isArray(data.sections)) {
        if (swCacheTag === 'fallback') {
          const localKbRev = localFallback.kbRevision ?? 1;
          const localBrandRev =
            localFallback.brandingRevision ?? localFallback.branding.revision ?? 1;
          const remoteKbRev = data.kbRevision ?? 1;
          const remoteBrandRev = data.brandingRevision ?? data.branding?.revision ?? 1;
          if (localKbRev > remoteKbRev || localBrandRev > remoteBrandRev) {
            return localFallback;
          }
        }
        return persistAdminStateLocally(data);
      }
    }
  } catch {
    // Offline fallback
  }
  return localFallback;
}

export async function updateAdminCategories(
  categories: TopicCategory[],
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  const res = await fetch('/api/admin/categories', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ categories }),
  });
  if (await checkAuthFailure(res)) return currentState;
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(err.message || err.error || 'Could not update topic categories.');
  }
  const json = (await res.json()) as { state: AdminConsoleState };
  return json.state ? persistAdminStateLocally(json.state, true, 'kb') : currentState;
}

class AdminServerHttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AdminServerHttpError';
    this.statusCode = statusCode;
  }
}

async function assertServerResponseOk(res: Response, fallbackMsg: string): Promise<void> {
  if (res.ok || res.redirected) return;
  const errJson = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  throw new AdminServerHttpError(
    res.status,
    errJson.message || errJson.error || `${fallbackMsg} (HTTP ${res.status})`
  );
}

export async function createAdminKbSection(
  draft: PolicyDraftInput,
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch('/api/admin/kb/sections', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Could not create policy guide');
    if (res.ok && !res.redirected) {
      const json = (await res.json()) as { state: AdminConsoleState };
      if (json.state) {
        return persistAdminStateLocally(json.state, true, 'kb');
      }
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
    // Offline network fallback mutation below
  }

  const rules = draft.keyRules
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
  const kws = draft.searchKeywords
    .split(/[,;\n]+/)
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  const verbatimClauses = (draft.verbatimClauses || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•>]\s*/, '').trim())
    .filter(Boolean);
  const supersedes = Array.isArray(draft.supersedes) ? draft.supersedes : [];
  const documentCode = draft.documentCode.trim() || 'CUSTOM-DOC';
  const newSec: PolicySection = {
    id: `custom-${Date.now().toString(36)}`,
    category: draft.category,
    categoryLabel: getCategoryLabel(draft.category, currentState.categories),
    documentCode,
    documentTitle: `${documentCode} — ${draft.sectionTitle.trim()}`,
    sectionCode: draft.sectionCode.trim() || 'Sec. 1',
    sectionTitle: draft.sectionTitle.trim() || 'Custom Policy Guide',
    effectiveDate: draft.effectiveDate?.trim() || new Date().toISOString().slice(0, 10),
    policyStatus: draft.policyStatus ?? 'active',
    ...(supersedes.length > 0 ? { supersedes } : {}),
    ...(verbatimClauses.length > 0 ? { verbatimClauses } : {}),
    summary: draft.summary.trim() || rules[0] || draft.sectionTitle.trim(),
    keyRules: rules.length > 0 ? rules : [draft.summary.trim()],
    fieldChecklist: ['Verify applicable requirements and record policy reference code.'],
    exceptionsAndEdgeCases: [],
    searchKeywords: kws,
    fullMarkdown:
      draft.fullMarkdown.trim() ||
      `### ${documentCode} — ${draft.sectionTitle}\n\n${draft.summary}\n\n${rules.map((r) => `- ${r}`).join('\n')}`,
    enabled: true,
    isCustom: true,
    updatedAt: new Date().toISOString(),
  };

  const targetLower = new Set(supersedes.map((t) => t.toLowerCase()));
  const nextExisting = currentState.sections.map((s) => {
    if (
      targetLower.size > 0 &&
      (targetLower.has(s.id.toLowerCase()) || targetLower.has(s.documentCode.toLowerCase()))
    ) {
      return {
        ...s,
        policyStatus: 'superseded' as const,
        supersededBy: documentCode,
        updatedAt: new Date().toISOString(),
      };
    }
    return s;
  });

  return persistAdminStateLocally(
    {
      ...currentState,
      sections: [newSec, ...nextExisting],
    },
    true,
    'kb'
  );
}

export async function updateAdminKbSection(
  id: string,
  patch: Record<string, unknown>,
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch(`/api/admin/kb/sections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Could not update policy guide');
    if (res.ok && !res.redirected) {
      const json = (await res.json()) as { state: AdminConsoleState };
      if (json.state) return persistAdminStateLocally(json.state, true, 'kb');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }

  const nextSections = currentState.sections.map((s) =>
    s.id === id ? ({ ...s, ...patch, updatedAt: new Date().toISOString() } as PolicySection) : s
  );
  return persistAdminStateLocally({ ...currentState, sections: nextSections }, true, 'kb');
}

export async function deleteAdminKbSection(
  id: string,
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch(`/api/admin/kb/sections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Could not delete policy guide');
    if (res.ok && !res.redirected) {
      const state = (await res.json()) as AdminConsoleState;
      if (state.sections) return persistAdminStateLocally(state, true, 'kb');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }

  return persistAdminStateLocally(
    {
      ...currentState,
      sections: currentState.sections.filter((s) => s.id !== id),
    },
    true,
    'kb'
  );
}

export async function resetAdminKb(): Promise<AdminConsoleState> {
  try {
    const res = await fetch('/api/admin/kb/reset', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (await checkAuthFailure(res)) return buildFallbackAdminState();
    await assertServerResponseOk(res, 'Could not reset policy library');
    if (res.ok && !res.redirected) {
      localStorage.removeItem(ADMIN_LOCAL_CACHE_KEY);
      const state = (await res.json()) as AdminConsoleState;
      if (state.sections) return persistAdminStateLocally(state, true, 'kb');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }
  return buildFallbackAdminState();
}

export async function updateAdminGovernance(
  patch: Partial<AdminGovernanceConfig>,
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch('/api/admin/config', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Could not update assistant rules');
    if (res.ok && !res.redirected) {
      const state = (await res.json()) as AdminConsoleState;
      if (state.config) return persistAdminStateLocally(state, true, 'kb');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }
  return persistAdminStateLocally(
    {
      ...currentState,
      config: {
        ...currentState.config,
        ...patch,
        updatedAt: new Date().toISOString(),
      },
    },
    true,
    'kb'
  );
}

export async function updateAdminBranding(
  patch: Partial<BrandingConfig>,
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch('/api/admin/branding', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Invalid branding update');
    if (res.ok && !res.redirected) {
      const json = (await res.json()) as { state: AdminConsoleState };
      if (json.state) return persistAdminStateLocally(json.state, true, 'branding');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error &&
        /logo|format|size|branding|permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }

  const nextBranding: BrandingConfig = {
    ...currentState.branding,
    ...patch,
    revision: (currentState.branding.revision ?? 1) + 1,
    updatedAt: new Date().toISOString(),
  };
  return persistAdminStateLocally(
    {
      ...currentState,
      branding: nextBranding,
      config: {
        ...currentState.config,
        organizationBanner:
          patch.broadcastBanner !== undefined
            ? patch.broadcastBanner
            : currentState.config.organizationBanner,
      },
    },
    true,
    'branding'
  );
}

export async function resetAdminBranding(
  currentState: AdminConsoleState
): Promise<AdminConsoleState> {
  try {
    const res = await fetch('/api/admin/branding/reset', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (await checkAuthFailure(res)) return currentState;
    await assertServerResponseOk(res, 'Could not reset branding');
    if (res.ok && !res.redirected) {
      const json = (await res.json()) as { state: AdminConsoleState };
      if (json.state) return persistAdminStateLocally(json.state, true, 'branding');
    }
  } catch (err) {
    if (
      err instanceof AdminServerHttpError ||
      (err instanceof Error && /permission|admin role|forbidden/i.test(err.message))
    ) {
      throw err;
    }
  }

  return persistAdminStateLocally(
    {
      ...currentState,
      branding: {
        ...createDefaultBrandingConfig(),
        revision: (currentState.branding.revision ?? 1) + 1,
      },
      config: { ...currentState.config, organizationBanner: '' },
    },
    true,
    'branding'
  );
}

export async function exportAdminBackup(
  fallbackState: AdminConsoleState
): Promise<AdminBackupPayload> {
  try {
    const res = await fetch('/api/admin/backup', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (res.ok && !res.redirected) {
      return (await res.json()) as AdminBackupPayload;
    }
  } catch {
    // Offline fallback
  }
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    config: fallbackState.config,
    branding: fallbackState.branding,
    categories: fallbackState.categories,
    sections: fallbackState.sections,
    shardRevisions: fallbackState.shardRevisions,
  };
}

export async function importAdminBackup(
  payload: Record<string, unknown>
): Promise<AdminConsoleState> {
  const res = await fetch('/api/admin/backup/import', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh your session and retry.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Failed to import admin backup JSON');
  }
  const state = (await res.json()) as AdminConsoleState;
  return persistAdminStateLocally(state, true, 'kb');
}

export function parseUploadedFileToDraft(
  fileName: string,
  content: string,
  categories?: TopicCategory[]
): PolicyDraftInput {
  return parseTextToPolicyDraft(fileName, content, null, categories);
}

export interface RbacUsersResponse {
  users: AdminUserRecord[];
  activeCount: number;
  storageBackend: StorageBackendKind;
  authMode: string;
  currentUserEmail: string;
  currentUserRole: AdminRole;
  rbacMatrix: AdminConsoleState['auth']['rbacMatrix'];
}

export async function fetchAdminRbacUsers(): Promise<RbacUsersResponse> {
  const res = await fetch('/api/admin/rbac/users', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || 'Could not load admin users.');
  }
  return (await res.json()) as RbacUsersResponse;
}

export async function assignAdminRbacUser(input: {
  email: string;
  displayName?: string;
  role: AdminRole;
  department?: string;
  notes?: string;
}): Promise<{ user: AdminUserRecord; users: AdminUserRecord[]; activeCount: number }> {
  const res = await fetch('/api/admin/rbac/users', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || 'Could not assign admin role.');
  }
  return (await res.json()) as {
    user: AdminUserRecord;
    users: AdminUserRecord[];
    activeCount: number;
  };
}

export async function updateAdminRbacUser(
  email: string,
  patch: {
    displayName?: string;
    role?: AdminRole;
    isActive?: boolean;
    department?: string;
    notes?: string;
  }
): Promise<{ user: AdminUserRecord; users: AdminUserRecord[]; activeCount: number }> {
  const res = await fetch(`/api/admin/rbac/users/${encodeURIComponent(email)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || 'Could not update admin account.');
  }
  return (await res.json()) as {
    user: AdminUserRecord;
    users: AdminUserRecord[];
    activeCount: number;
  };
}

export async function removeAdminRbacUser(
  email: string
): Promise<{ ok: boolean; users: AdminUserRecord[]; activeCount: number }> {
  const res = await fetch(`/api/admin/rbac/users/${encodeURIComponent(email)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || 'Could not remove admin account.');
  }
  return (await res.json()) as { ok: boolean; users: AdminUserRecord[]; activeCount: number };
}

export async function fetchAdminAuditLogs(
  limit = 40
): Promise<{ logs: AdminAuditLogEntry[]; storageBackend: StorageBackendKind }> {
  const res = await fetch(`/api/admin/audit-logs?limit=${encodeURIComponent(String(limit))}`, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (await checkAuthFailure(res)) {
    throw new Error('Sign-in expired. Please refresh and try again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(err.message || err.error || 'Could not load activity log.');
  }
  return (await res.json()) as { logs: AdminAuditLogEntry[]; storageBackend: StorageBackendKind };
}
