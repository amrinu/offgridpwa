#!/usr/bin/env node
/**
 * OffgridPWA Knowledge Pack CLI Builder (`scripts/build-knowledge-pack.mjs`)
 *
 * Compiles any organization's folder of policy documents (`.md`, `.txt`, `.csv`, `.json`, `.pdf`)
 * plus optional `pack.config.json` into a deployable offline Knowledge Pack (`corpus.json` +
 * `vault-fulltext.json`) that can be mounted directly via `KNOWLEDGE_PACK_DIR=/path/to/pack`.
 *
 * Usage:
 *   npm run pack:build -- --input ./my-policies --output ./my-pack [--name "Acme Ops Handbook"] [--version 1.0.0]
 *
 * Subfolders inside `--input` map automatically to topic categories if `pack.config.json` is omitted!
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SUPPORTED_EXTS = new Set(['.md', '.txt', '.csv', '.json', '.pdf']);

function parseArgs(argv) {
  const args = {
    input: '',
    output: '',
    name: '',
    version: '1.0.0',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '--input' || a === '-i') && argv[i + 1]) args.input = argv[++i];
    else if ((a === '--output' || a === '-o') && argv[i + 1]) args.output = argv[++i];
    else if (a === '--name' && argv[i + 1]) args.name = argv[++i];
    else if (a === '--version' && argv[i + 1]) args.version = argv[++i];
  }
  return args;
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function titleCase(str) {
  return String(str || '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

const FORBIDDEN_FM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { meta: Object.create(null), body: text };
  const meta = Object.create(null);
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key && !FORBIDDEN_FM_KEYS.has(key)) meta[key] = val;
  }
  return { meta, body: text.slice(match[0].length) };
}

function stripBom(str) {
  return typeof str === 'string' && str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
}

function escapeMdTableCell(raw) {
  return String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function allocateUniqueId(rawCandidate, usedIds) {
  const base = slugify(rawCandidate) || 'doc';
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let n = 2;
  while (usedIds.has(`${base}-${n}`)) n += 1;
  const unique = `${base}-${n}`;
  usedIds.add(unique);
  return unique;
}

function parseCsvRows(csvText) {
  const cleanText = stripBom(csvText);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"' && cleanText[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && cleanText[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function csvToMarkdown(csvText, fileName) {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) return stripBom(csvText);
  const headers = rows[0].map((h, idx) => escapeMdTableCell(h) || `Column ${idx + 1}`);
  const dataRows = rows.slice(1);
  const title = titleCase(fileName.replace(/\.csv$/i, ''));
  const mdLines = [`# ${title}`, ''];
  if (headers.length > 0) {
    mdLines.push(`| ${headers.join(' | ')} |`);
    mdLines.push(`| ${headers.map(() => '---').join(' | ')} |`);
    for (const r of dataRows) {
      const padded = headers.map((_, idx) => escapeMdTableCell(r[idx] || ''));
      mdLines.push(`| ${padded.join(' | ')} |`);
    }
    mdLines.push('');
    for (const r of dataRows.slice(0, 10)) {
      const line = r.map((c) => String(c || '').replace(/\r?\n/g, ' ').trim()).filter(Boolean).join(' — ');
      if (line) mdLines.push(`- ${line}`);
    }
  }
  return mdLines.join('\n');
}

function normalizeStructuredJsonEntries(parsed) {
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.sections)
      ? parsed.sections
      : parsed && typeof parsed === 'object'
        ? [parsed]
        : [];
  return items.filter(
    (it) =>
      it &&
      typeof it === 'object' &&
      !Array.isArray(it) &&
      (typeof it.sectionTitle === 'string' ||
        typeof it.title === 'string' ||
        typeof it.summary === 'string' ||
        typeof it.fullMarkdown === 'string')
  );
}

const MAX_PDF_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_PDF_TOTAL_INFLATED_BYTES = 16 * 1024 * 1024;

function extractSimplePdfText(buf) {
  if (buf.byteLength > MAX_PDF_INPUT_BYTES) {
    return { title: null, text: '' };
  }
  const rawLatin1 = buf.toString('latin1');
  const titleMatch = /\/Title\s*\(([^)]{1,240})\)/.exec(rawLatin1);
  const title = titleMatch ? titleMatch[1].replace(/\\([()\\])/g, '$1').trim() : null;
  const decodedParts = [];
  let pos = 0;
  let totalInflated = 0;
  while (pos < rawLatin1.length && totalInflated < MAX_PDF_TOTAL_INFLATED_BYTES) {
    const sIdx = rawLatin1.indexOf('stream', pos);
    if (sIdx === -1) break;
    let start = sIdx + 6;
    if (rawLatin1[start] === '\r' && rawLatin1[start + 1] === '\n') start += 2;
    else if (rawLatin1[start] === '\n' || rawLatin1[start] === '\r') start += 1;
    else {
      pos = sIdx + 6;
      continue;
    }
    const eIdx = rawLatin1.indexOf('endstream', start);
    if (eIdx === -1) break;
    const dict = rawLatin1.slice(Math.max(0, sIdx - 400), sIdx);
    const isFlate = /\/FlateDecode\b/.test(dict);
    const isImg = /\/Subtype\s*\/Image\b/.test(dict);
    if (!isImg && eIdx > start) {
      let streamStr = '';
      const slice = buf.subarray(start, eIdx);
      if (isFlate) {
        try {
          const out = zlib.inflateSync(slice, { maxOutputLength: 8 * 1024 * 1024 });
          totalInflated += out.byteLength;
          streamStr = out.toString('latin1');
        } catch {
          try {
            const out = zlib.inflateRawSync(slice, { maxOutputLength: 8 * 1024 * 1024 });
            totalInflated += out.byteLength;
            streamStr = out.toString('latin1');
          } catch {
            streamStr = '';
          }
        }
      } else {
        totalInflated += slice.byteLength;
        streamStr = slice.toString('latin1');
      }
      if (streamStr.includes('BT') && streamStr.includes('ET')) {
        const tjLits = streamStr.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g);
        for (const m of tjLits) {
          decodedParts.push(m[1].replace(/\\([()\\])/g, '$1').trim());
        }
        const tjArrays = streamStr.matchAll(/\[([\s\S]*?)\]\s*TJ/g);
        for (const arrMatch of tjArrays) {
          const pieces = [];
          for (const lit of arrMatch[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
            pieces.push(lit[1].replace(/\\([()\\])/g, '$1'));
          }
          const joined = pieces.join('').trim();
          if (joined) decodedParts.push(joined);
        }
      }
    }
    pos = eIdx + 9;
  }
  return { title, text: decodedParts.filter(Boolean).join('\n') };
}

function detectCode(text, fileName) {
  const universal = text.match(/\b([A-Z]{2,6}-\d{2,4}(?:[-./]\d{1,4})?)\b/);
  if (universal) return universal[1].trim();
  const knownPrefix = text.match(
    /\b(?:POL|SOP|EMG|CMP|OPS|DOC|CIR|ISO|STD|HR|FIN)[-\s]?[A-Za-z0-9-]+/i
  );
  if (knownPrefix && /\d/.test(knownPrefix[0])) return knownPrefix[0].trim();
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .slice(0, 48)
    .toUpperCase();
}

function extractKeywords(text) {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'under', 'shall', 'must', 'will',
    'have', 'been', 'into', 'upon', 'only', 'also', 'when', 'each', 'more', 'than', 'their',
  ]);
  const counts = new Map();
  for (const w of text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)) {
    if (w.length < 3 || stop.has(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([w]) => w);
}

async function collectFiles(dir, baseDir = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (
      entry.name.startsWith('.') ||
      entry.name === 'pack.config.json' ||
      entry.name === 'corpus.json' ||
      entry.name === 'vault-fulltext.json'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(full, baseDir)));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SUPPORTED_EXTS.has(ext)) {
        results.push({ fullPath: full, relPath: path.relative(baseDir, full), ext });
      }
    }
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !args.output) {
    console.error(
      'Usage: npm run pack:build -- --input <docs-dir> --output <pack-dir> [--name "Pack Name"] [--version 1.0.0]'
    );
    process.exit(1);
  }

  const inputDir = path.resolve(args.input);
  const outputDir = path.resolve(args.output);
  if (!existsSync(inputDir)) {
    throw new Error(`Input directory does not exist: ${inputDir}`);
  }

  const configPath = path.join(inputDir, 'pack.config.json');
  const userConfig = existsSync(configPath)
    ? JSON.parse(stripBom(await fs.readFile(configPath, 'utf8')))
    : {};

  const files = await collectFiles(inputDir);
  if (files.length === 0) {
    throw new Error(`No supported documents (.md, .txt, .csv, .json, .pdf) found in ${inputDir}`);
  }

  const categoryMap = new Map();
  if (Array.isArray(userConfig.categories)) {
    for (const c of userConfig.categories) {
      if (c && c.id && c.label) {
        categoryMap.set(slugify(c.id), {
          id: slugify(c.id),
          label: String(c.label),
          shortLabel: String(c.shortLabel || c.label).slice(0, 28),
          description: String(c.description || ''),
          keywords: Array.isArray(c.keywords) ? c.keywords : [],
          followUpPrompts: Array.isArray(c.followUpPrompts) ? c.followUpPrompts : [],
        });
      }
    }
  }

  const sections = [];
  const vaultDocuments = [];
  const usedIds = new Set();

  const ensureCategory = (rawSlug) => {
    const catSlug = slugify(rawSlug || Array.from(categoryMap.keys())[0] || 'general') || 'general';
    if (!categoryMap.has(catSlug)) {
      const catLabel = titleCase(catSlug);
      categoryMap.set(catSlug, {
        id: catSlug,
        label: catLabel,
        shortLabel: catLabel.slice(0, 24),
        description: `${catLabel} policies and operational guides`,
        keywords: [catSlug],
        followUpPrompts: [],
      });
    }
    return categoryMap.get(catSlug);
  };

  for (const file of files) {
    const fileName = path.basename(file.relPath);
    const topFolder = file.relPath.includes(path.sep) ? file.relPath.split(path.sep)[0] : '';

    // Handle structured JSON policy files (single section or array of sections)
    if (file.ext === '.json') {
      const rawJson = stripBom(await fs.readFile(file.fullPath, 'utf8'));
      try {
        const parsed = JSON.parse(rawJson);
        const entries = normalizeStructuredJsonEntries(parsed);
        if (entries.length > 0) {
          for (const entry of entries) {
            const cat = ensureCategory(entry.category || topFolder);
            const sectionTitle = String(
              entry.sectionTitle || entry.title || titleCase(fileName.replace(/\.json$/i, ''))
            ).trim();
            const documentCode = String(
              entry.documentCode || entry.code || detectCode(rawJson, fileName)
            ).trim();
            const sectionCode = String(entry.sectionCode || 'Sec. 1').trim();
            const effectiveDate = String(
              entry.effectiveDate || new Date().toISOString().slice(0, 10)
            ).trim();
            const policyStatus = ['active', 'superseded', 'draft'].includes(entry.policyStatus)
              ? entry.policyStatus
              : 'active';
            const keyRules = Array.isArray(entry.keyRules)
              ? entry.keyRules.map((r) => String(r).trim()).filter(Boolean)
              : [];
            const verbatimClauses = Array.isArray(entry.verbatimClauses)
              ? entry.verbatimClauses.map((v) => String(v).trim()).filter(Boolean)
              : [];
            const summary = String(
              entry.summary || keyRules[0] || sectionTitle
            )
              .trim()
              .slice(0, 600);
            const fullMarkdown = String(
              entry.fullMarkdown ||
                `# ${documentCode} — ${sectionTitle}\n\n${summary}\n\n${keyRules.map((r) => `- ${r}`).join('\n')}`
            ).trim();
            const id = allocateUniqueId(
              entry.id || `${cat.id}-${documentCode}-${sectionTitle}`,
              usedIds
            );

            sections.push({
              id,
              category: cat.id,
              categoryLabel: cat.label,
              documentCode,
              documentTitle: String(entry.documentTitle || `${documentCode} — ${sectionTitle}`),
              sectionCode,
              sectionTitle,
              effectiveDate,
              policyStatus,
              ...(entry.supersededBy ? { supersededBy: String(entry.supersededBy) } : {}),
              ...(Array.isArray(entry.supersedes) && entry.supersedes.length > 0
                ? { supersedes: entry.supersedes.map(String) }
                : {}),
              ...(verbatimClauses.length > 0 ? { verbatimClauses } : {}),
              summary,
              keyRules: keyRules.length > 0 ? keyRules : [summary],
              fieldChecklist: Array.isArray(entry.fieldChecklist)
                ? entry.fieldChecklist.map(String)
                : keyRules.slice(0, 3),
              exceptionsAndEdgeCases: Array.isArray(entry.exceptionsAndEdgeCases)
                ? entry.exceptionsAndEdgeCases.map(String)
                : [],
              searchKeywords: Array.isArray(entry.searchKeywords)
                ? entry.searchKeywords.map((k) => String(k).toLowerCase())
                : extractKeywords(`${documentCode} ${sectionTitle} ${summary} ${keyRules.join(' ')}`),
              fullMarkdown: fullMarkdown.slice(0, 16_000),
              enabled: entry.enabled !== false,
              isCustom: false,
            });

            vaultDocuments.push({
              fid: id,
              documentCode,
              documentTitle: sectionTitle,
              category: cat.id,
              categoryLabel: cat.label,
              effectiveDate,
              policyStatus,
              ...(entry.supersededBy ? { supersededBy: String(entry.supersededBy) } : {}),
              sourceFile: file.relPath,
              charCount: fullMarkdown.length,
              fullText: fullMarkdown,
            });
          }
          continue;
        }
      } catch {
        // Fall through to plain-text ingestion if malformed JSON
      }
    }

    let rawText = '';
    let preferredTitle = null;
    if (file.ext === '.pdf') {
      const pdfBuf = await fs.readFile(file.fullPath);
      const res = extractSimplePdfText(pdfBuf);
      rawText = res.text || `# ${titleCase(fileName.replace(/\.pdf$/i, ''))}\n\nPDF document (${fileName}).`;
      preferredTitle = res.title;
    } else if (file.ext === '.csv') {
      rawText = csvToMarkdown(await fs.readFile(file.fullPath, 'utf8'), fileName);
    } else {
      rawText = stripBom(await fs.readFile(file.fullPath, 'utf8'));
    }

    const { meta, body } = parseFrontmatter(rawText);
    const trimmed = body.trim();
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/m);

    const cat = ensureCategory(meta.category || topFolder);

    const sectionTitle =
      meta.title ||
      (headingMatch ? headingMatch[1].trim() : '') ||
      preferredTitle ||
      titleCase(fileName.replace(/\.[^.]+$/, ''));
    const documentCode = meta.document_code || meta.code || detectCode(trimmed, fileName);
    const sectionCode = meta.section_code || 'Sec. 1';
    const effectiveDate = meta.effective_date || new Date().toISOString().slice(0, 10);
    const policyStatus = ['active', 'superseded', 'draft'].includes(meta.policy_status)
      ? meta.policy_status
      : 'active';

    const bullets = lines
      .filter((l) => /^(?:[-*•]|\d+\.)\s+/.test(l))
      .map((l) => l.replace(/^(?:[-*•]|\d+\.)\s+/, '').trim())
      .filter((l) => l.length > 6)
      .slice(0, 10);
    const quotes = lines
      .filter((l) => l.startsWith('>'))
      .map((l) => l.replace(/^>\s*["“]?|["”]?\s*$/g, '').trim())
      .filter((l) => l.length > 10)
      .slice(0, 4);

    const firstProse = trimmed
      .split(/\r?\n\r?\n/)
      .map((b) => b.replace(/^#+\s+.+$/gm, '').trim())
      .find((b) => b.length > 18 && !b.startsWith('-') && !b.startsWith('>'));

    const summary = (meta.summary || firstProse || bullets[0] || sectionTitle).slice(0, 600);
    const id = allocateUniqueId(`${cat.id}-${documentCode}-${sectionTitle}`, usedIds);

    sections.push({
      id,
      category: cat.id,
      categoryLabel: cat.label,
      documentCode,
      documentTitle: `${documentCode} — ${sectionTitle}`,
      sectionCode,
      sectionTitle,
      effectiveDate,
      policyStatus,
      ...(meta.superseded_by ? { supersededBy: meta.superseded_by } : {}),
      ...(quotes.length > 0 ? { verbatimClauses: quotes } : {}),
      summary,
      keyRules: bullets.length > 0 ? bullets : [summary],
      fieldChecklist: bullets.slice(0, 3),
      exceptionsAndEdgeCases: [],
      searchKeywords: extractKeywords(`${documentCode} ${sectionTitle} ${summary} ${bullets.join(' ')}`),
      fullMarkdown: trimmed.slice(0, 16_000),
      enabled: true,
      isCustom: false,
    });

    vaultDocuments.push({
      fid: id,
      documentCode,
      documentTitle: sectionTitle,
      category: cat.id,
      categoryLabel: cat.label,
      effectiveDate,
      policyStatus,
      ...(meta.superseded_by ? { supersededBy: meta.superseded_by } : {}),
      sourceFile: file.relPath,
      charCount: trimmed.length,
      fullText: trimmed,
    });
  }

  const categories = Array.from(categoryMap.values());
  const packPayload = {
    packName: args.name || userConfig.packName || titleCase(path.basename(inputDir)),
    packVersion: args.version || userConfig.packVersion || '1.0.0',
    description:
      userConfig.description || `Compiled Knowledge Pack (${sections.length} documents across ${categories.length} categories)`,
    ...(userConfig.branding ? { branding: userConfig.branding } : {}),
    ...(userConfig.starterPrompts ? { starterPrompts: userConfig.starterPrompts } : {}),
    categories,
    sections,
  };

  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(
    path.join(outputDir, 'corpus.json'),
    JSON.stringify(packPayload, null, 2) + '\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(outputDir, 'vault-fulltext.json'),
    JSON.stringify(vaultDocuments, null, 2) + '\n',
    'utf8'
  );

  console.log(
    `[pack:build] Built "${packPayload.packName}" (${sections.length} sections, ${categories.length} categories) -> ${outputDir}`
  );
}

main().catch((err) => {
  console.error('[pack:build] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
