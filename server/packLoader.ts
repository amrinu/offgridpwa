/**
 * Runtime Knowledge Pack Loader (`server/packLoader.ts`).
 *
 * Loads either:
 * 1. An organization's custom Knowledge Pack directory configured via `KNOWLEDGE_PACK_DIR`
 *    (built using `npm run pack:build -- --input ./docs --output ./my-pack`), OR
 * 2. The built-in universal Field Operations & Policy Handbook starter pack.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TOPIC_CATEGORIES,
  STARTER_KNOWLEDGE_PACK,
  STARTER_POLICY_SECTIONS,
  slugifyCategoryId,
} from '../src/data/knowledgePack';
import type { PolicySection, StarterPromptItem, TopicCategory } from '../src/types';
import rawStarterVault from './data/starterVaultFullText.json' with { type: 'json' };
import { defaultLogger } from './logger';
import { parseSafeJson } from './safeJson';

export interface RawVaultDocument {
  fid: string;
  documentCode: string;
  documentTitle: string;
  category: string;
  categoryLabel: string;
  effectiveDate: string;
  policyStatus: 'active' | 'superseded' | 'draft';
  supersededBy?: string | null;
  sourceFile: string;
  charCount: number;
  fullText: string;
}

export interface LoadedKnowledgePack {
  packName: string;
  packVersion: string;
  description: string;
  sourceDir: string | null;
  categories: TopicCategory[];
  sections: PolicySection[];
  vaultDocuments: RawVaultDocument[];
  starterPrompts?: StarterPromptItem[];
  brandingOverrides?: {
    appName?: string;
    organizationName?: string;
    welcomeHeadline?: string;
    welcomeSubtitle?: string;
    primaryColor?: string;
  };
}

function normalizeCategories(raw: unknown): TopicCategory[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_TOPIC_CATEGORIES;
  const seen = new Set<string>();
  const out: TopicCategory[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim().slice(0, 80) : '';
    const id = slugifyCategoryId(
      typeof rec.id === 'string' && rec.id.trim() ? rec.id : label
    );
    if (!id || id === 'all' || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: label || id,
      shortLabel:
        typeof rec.shortLabel === 'string' && rec.shortLabel.trim()
          ? rec.shortLabel.trim().slice(0, 32)
          : (label || id).slice(0, 24),
      description:
        typeof rec.description === 'string' ? rec.description.trim().slice(0, 220) : '',
      keywords: Array.isArray(rec.keywords)
        ? rec.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 30)
        : [],
      followUpPrompts: Array.isArray(rec.followUpPrompts)
        ? rec.followUpPrompts.map((p) => String(p).trim()).filter(Boolean).slice(0, 4)
        : [],
    });
  }
  return out.length > 0 ? out : DEFAULT_TOPIC_CATEGORIES;
}

export function loadKnowledgePack(env: NodeJS.ProcessEnv = process.env): LoadedKnowledgePack {
  const packDir = (env.KNOWLEDGE_PACK_DIR || '').trim();
  if (packDir) {
    const resolvedDir = path.resolve(packDir);
    const corpusPath = path.join(resolvedDir, 'corpus.json');
    if (fs.existsSync(corpusPath)) {
      try {
        const rawCorpus = parseSafeJson(fs.readFileSync(corpusPath, 'utf8')) as
          | {
              packName?: string;
              packVersion?: string;
              description?: string;
              categories?: TopicCategory[];
              sections?: PolicySection[];
              starterPrompts?: StarterPromptItem[];
              branding?: LoadedKnowledgePack['brandingOverrides'];
            }
          | PolicySection[];

        const isWrapped = !Array.isArray(rawCorpus) && typeof rawCorpus === 'object' && rawCorpus !== null;
        const sections: PolicySection[] = isWrapped
          ? Array.isArray(rawCorpus.sections)
            ? rawCorpus.sections
            : []
          : Array.isArray(rawCorpus)
            ? rawCorpus
            : [];

        const configPath = path.join(resolvedDir, 'pack.config.json');
        let rawConfig: Record<string, unknown> = {};
        if (fs.existsSync(configPath)) {
          try {
            const parsedCfg = parseSafeJson(fs.readFileSync(configPath, 'utf8'));
            if (parsedCfg && typeof parsedCfg === 'object' && !Array.isArray(parsedCfg)) {
              rawConfig = parsedCfg as Record<string, unknown>;
            }
          } catch (err) {
            defaultLogger.warn('pack_config_parse_failed', { configPath, error: err });
          }
        }

        const categories = normalizeCategories(
          (isWrapped ? rawCorpus.categories : undefined) ?? rawConfig.categories
        );

        const vaultPath = path.join(resolvedDir, 'vault-fulltext.json');
        let vaultDocuments: RawVaultDocument[] = [];
        if (fs.existsSync(vaultPath)) {
          try {
            const parsedVault = parseSafeJson(fs.readFileSync(vaultPath, 'utf8'));
            if (Array.isArray(parsedVault)) {
              vaultDocuments = parsedVault as RawVaultDocument[];
            }
          } catch (err) {
            defaultLogger.warn('pack_vault_parse_failed', { vaultPath, error: err });
          }
        }

        if (vaultDocuments.length === 0 && sections.length > 0) {
          vaultDocuments = sections.map((sec) => ({
            fid: sec.id,
            documentCode: sec.documentCode,
            documentTitle: sec.documentTitle || sec.sectionTitle,
            category: sec.category,
            categoryLabel: sec.categoryLabel,
            effectiveDate: sec.effectiveDate,
            policyStatus: sec.policyStatus ?? 'active',
            supersededBy: sec.supersededBy ?? null,
            sourceFile: `${sec.id}.md`,
            charCount: (sec.fullMarkdown || sec.summary).length,
            fullText: sec.fullMarkdown || sec.summary,
          }));
        }

        if (sections.length > 0) {
          return {
            packName:
              (isWrapped && rawCorpus.packName) ||
              (typeof rawConfig.packName === 'string' ? rawConfig.packName : '') ||
              path.basename(resolvedDir),
            packVersion:
              (isWrapped && rawCorpus.packVersion) ||
              (typeof rawConfig.packVersion === 'string' ? rawConfig.packVersion : '') ||
              '1.0.0',
            description:
              (isWrapped && rawCorpus.description) ||
              (typeof rawConfig.description === 'string' ? rawConfig.description : '') ||
              'Custom organization Knowledge Pack',
            sourceDir: resolvedDir,
            categories,
            sections: sections.map((s) => ({
              ...s,
              policyStatus: s.policyStatus ?? 'active',
              enabled: s.enabled !== false,
            })),
            vaultDocuments,
            starterPrompts:
              (isWrapped && rawCorpus.starterPrompts) ||
              (Array.isArray(rawConfig.starterPrompts)
                ? (rawConfig.starterPrompts as StarterPromptItem[])
                : undefined),
            brandingOverrides:
              (isWrapped && rawCorpus.branding) ||
              (rawConfig.branding && typeof rawConfig.branding === 'object'
                ? (rawConfig.branding as LoadedKnowledgePack['brandingOverrides'])
                : undefined),
          };
        }
      } catch (err) {
        defaultLogger.warn('knowledge_pack_load_failed_using_starter', {
          packDir: resolvedDir,
          error: err,
        });
      }
    }
  }

  return {
    packName: STARTER_KNOWLEDGE_PACK.packName,
    packVersion: STARTER_KNOWLEDGE_PACK.packVersion,
    description: STARTER_KNOWLEDGE_PACK.description,
    sourceDir: null,
    categories: DEFAULT_TOPIC_CATEGORIES.map((c) => ({ ...c })),
    sections: STARTER_POLICY_SECTIONS.map((s) => ({ ...s })),
    vaultDocuments: rawStarterVault as RawVaultDocument[],
  };
}
