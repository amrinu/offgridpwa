import type { PolicySection, TopicCategory, TopicCategoryId } from '../types';
import rawPack from './starterPack.json' with { type: 'json' };

export interface KnowledgePackDefinition {
  packName: string;
  packVersion: string;
  description: string;
  categories: TopicCategory[];
  sections: PolicySection[];
}

export const STARTER_KNOWLEDGE_PACK: KnowledgePackDefinition =
  rawPack as KnowledgePackDefinition;

export const DEFAULT_TOPIC_CATEGORIES: TopicCategory[] = STARTER_KNOWLEDGE_PACK.categories.map(
  (c) => ({
    ...c,
    keywords: c.keywords ? [...c.keywords] : [],
    followUpPrompts: c.followUpPrompts ? [...c.followUpPrompts] : [],
  })
);

export const STARTER_POLICY_SECTIONS: PolicySection[] = STARTER_KNOWLEDGE_PACK.sections.map(
  (s) => ({
    ...s,
    policyStatus: s.policyStatus ?? 'active',
    enabled: s.enabled !== false,
    isCustom: false,
  })
);

export const STARTER_DOCUMENT_COUNT = STARTER_POLICY_SECTIONS.length;

/**
 * Single source of truth for Active-Only RAG Exclusion:
 * Only sections that are enabled AND have policyStatus === 'active' (default)
 * enter Cloud Hybrid RAG or On-Device Gemma 3 RAG.
 * Superseded and draft policies remain auditable in Admin but NEVER mix into answers.
 */
export function isPolicySectionActiveForRag(sec: PolicySection): boolean {
  if (sec.enabled === false) return false;
  const status = sec.policyStatus ?? 'active';
  return status === 'active';
}

export function slugifyCategoryId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function buildCategoryMap(
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): Map<string, TopicCategory> {
  const map = new Map<string, TopicCategory>();
  for (const cat of categories) {
    if (cat && cat.id) {
      map.set(cat.id, cat);
    }
  }
  return map;
}

export function getCategoryLabel(
  categoryId: TopicCategoryId,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): string {
  if (categoryId === 'all') return 'All Policies';
  const match = categories.find((c) => c.id === categoryId);
  if (match) return match.label;
  return categoryId
    .split(/[-_]+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function getCategoryShortLabel(
  categoryId: TopicCategoryId,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): string {
  if (categoryId === 'all') return 'All Topics';
  const match = categories.find((c) => c.id === categoryId);
  if (match) return match.shortLabel || match.label;
  return getCategoryLabel(categoryId, categories);
}

export function isValidCategoryFilter(
  val: unknown,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): val is TopicCategoryId {
  if (typeof val !== 'string' || !val.trim()) return false;
  if (val === 'all') return true;
  if (categories.some((c) => c.id === val)) return true;
  // Accept valid custom slugified category IDs across pack updates
  return /^[a-z0-9][a-z0-9-]{0,47}$/.test(val);
}

export function resolveValidSectionCategory(
  val: unknown,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): string {
  const fallback = categories[0]?.id || 'governance-core';
  if (typeof val !== 'string' || !val.trim()) return fallback;
  const cleaned = slugifyCategoryId(val);
  if (!cleaned || cleaned === 'all') return fallback;
  if (categories.some((c) => c.id === cleaned)) return cleaned;
  return fallback;
}

export function getDefaultFollowUpPrompts(
  categoryId: TopicCategoryId,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES,
  sections: PolicySection[] = STARTER_POLICY_SECTIONS
): string[] {
  const cat = categories.find((c) => c.id === categoryId);
  if (cat?.followUpPrompts && cat.followUpPrompts.length > 0) {
    return cat.followUpPrompts.slice(0, 3);
  }
  const activeInCat = sections.filter(
    (s) => isPolicySectionActiveForRag(s) && (categoryId === 'all' || s.category === categoryId)
  );
  if (activeInCat.length > 0) {
    return activeInCat
      .slice(0, 3)
      .map((s) => `What are the key rules under ${s.documentCode} (${s.sectionTitle})?`);
  }
  return [
    'What are the operational spending approval limits under POL-2026-01?',
    'How does Force Majeure protect field operations during severe weather (EMG-2026-01)?',
    'How quickly must a suspected data breach be reported under CMP-2026-01?',
  ];
}
