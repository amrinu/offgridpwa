import { DEFAULT_TOPIC_CATEGORIES, resolveValidSectionCategory } from '../data/knowledgePack';
import type { PolicySection, PolicyStatus, TopicCategory } from '../types';
import { extractPdfTextFromBytes } from './pdfTextExtractor';

export interface PolicyDraftInput {
  category: string;
  documentCode: string;
  sectionCode: string;
  sectionTitle: string;
  effectiveDate?: string;
  policyStatus?: PolicyStatus;
  supersedes?: string[];
  verbatimClauses?: string;
  summary: string;
  keyRules: string;
  searchKeywords: string;
  fullMarkdown: string;
}

export interface ParsedKbDocumentPreview {
  id: string;
  fileName: string;
  fileType: 'pdf' | 'png' | 'jpg' | 'webp' | 'md' | 'txt' | 'csv' | 'json';
  sizeBytes: number;
  pageCount?: number;
  conversionMethod?: 'ai-multimodal' | 'local-pdf-fallback' | 'local-image-fallback' | 'local-text';
  conversionModelLabel?: string;
  diagramNotes?: string[];
  draft: PolicyDraftInput;
  warnings: string[];
}

/**
 * Dynamically scores uploaded text against the active workspace's `TopicCategory[]` keywords,
 * labels, and descriptions so any organization's taxonomy classifies uploads automatically.
 */
export function detectCategoryFromText(
  text: string,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): string {
  const safeCats = categories.length > 0 ? categories : DEFAULT_TOPIC_CATEGORIES;
  const lower = text.toLowerCase();
  let bestId = safeCats[0].id;
  let bestScore = -1;

  for (const cat of safeCats) {
    let score = 0;
    const bag = new Set<string>([
      ...(cat.keywords ?? []),
      ...cat.label.toLowerCase().split(/[^a-z0-9]+/),
      ...cat.description.toLowerCase().split(/[^a-z0-9]+/),
    ]);
    for (const kw of bag) {
      const clean = kw.trim().toLowerCase();
      if (clean.length < 3) continue;
      if (lower.includes(clean)) {
        score += clean.includes(' ') ? 3 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = cat.id;
    }
  }
  return bestId;
}

export function detectDocumentCodeFromText(text: string, fallbackName: string): string {
  const structuredMatch = text.match(
    /\b(?:POL|SOP|EMG|CMP|OPS|DOC|CIR|MEMO|ISO|DIR|STD|HR|FIN|SEC)[-\s]?(?:No\.?\s*)?[A-Za-z0-9]+(?:[-./][A-Za-z0-9]+){0,2}\b/
  );
  if (structuredMatch && /\d/.test(structuredMatch[0])) {
    return structuredMatch[0].replace(/\s+/g, ' ').trim();
  }
  const universalCodeMatch = text.match(/\b([A-Z]{2,6}-\d{2,4}(?:[-./]\d{1,4})?)\b/);
  if (universalCodeMatch) {
    return universalCodeMatch[1].trim();
  }
  const formalMatch = text.match(
    /\b(?:Policy|SOP|Standard|Directive|Circular|Protocol|Bulletin|Handbook)\s*(?:No\.?\s*|#)?[A-Za-z0-9-]+(?:,?\s*s\.?\s*\d{4})?/i
  );
  if (formalMatch && /\d/.test(formalMatch[0])) {
    return formalMatch[0].replace(/\s+/g, ' ').trim();
  }
  const cleanName = fallbackName
    .replace(/\.(pdf|png|jpe?g|webp|md|txt|csv|json)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return cleanName ? cleanName.slice(0, 48).toUpperCase() : 'DOC-UPLOAD';
}

export function extractKeywordsFromContent(text: string): string {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'under', 'shall', 'must',
    'will', 'have', 'been', 'into', 'upon', 'only', 'also', 'when', 'each', 'more',
    'than', 'their', 'they', 'your', 'about', 'other', 'section', 'policy', 'document',
    'para', 'como', 'pour', 'avec', 'dans', 'yang', 'untuk', 'dari', 'dengan',
  ]);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  const counts = new Map<string, number>();
  for (const t of tokens) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([w]) => w)
    .join(', ');
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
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
      if (ch === '\r' && csvText[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

export function parseTextToPolicyDraft(
  fileName: string,
  content: string,
  preferredTitle?: string | null,
  categories: TopicCategory[] = DEFAULT_TOPIC_CATEGORIES
): PolicyDraftInput {
  const trimmed = content.trim();
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith('.json')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawCat = String(obj.category || '').toLowerCase();
      const category = rawCat
        ? resolveValidSectionCategory(rawCat, categories)
        : detectCategoryFromText(trimmed, categories);
      const kws = obj.searchKeywords ?? obj.keywords;
      return {
        category,
        documentCode: String(
          obj.documentCode || detectDocumentCodeFromText(trimmed, fileName)
        ),
        sectionCode: String(obj.sectionCode || 'Sec. 1'),
        sectionTitle: String(obj.sectionTitle || obj.title || fileName.replace(/\.json$/i, '')),
        summary: String(obj.summary || ''),
        keyRules: Array.isArray(obj.keyRules)
          ? obj.keyRules.join('\n')
          : String(obj.keyRules || ''),
        searchKeywords: Array.isArray(kws)
          ? kws.join(', ')
          : String(kws || extractKeywordsFromContent(trimmed)),
        fullMarkdown: String(obj.fullMarkdown || trimmed),
      };
    } catch {
      // Fall through to structured text parser
    }
  }

  if (lowerName.endsWith('.csv')) {
    const rows = parseCsvRows(trimmed);
    const headers = (rows[0] || []).map((h) => h.toLowerCase());
    const dataRows = rows.slice(1);
    const titleIdx = headers.findIndex((h) => /title|rule|policy|topic|name/.test(h));
    const codeIdx = headers.findIndex((h) => /code|ref|id|doc/.test(h));
    const summaryIdx = headers.findIndex((h) => /summary|desc|detail|guideline|amount/.test(h));
    const catIdx = headers.findIndex((h) => /category|department|sector|topic/.test(h));

    const rules = dataRows
      .map((r) => {
        if (titleIdx >= 0 && summaryIdx >= 0 && r[titleIdx] && r[summaryIdx]) {
          return `${r[titleIdx]}: ${r[summaryIdx]}`;
        }
        return r.filter(Boolean).join(' — ');
      })
      .filter(Boolean)
      .slice(0, 12);

    const firstRow = dataRows[0] || [];
    const baseName = fileName.replace(/\.csv$/i, '').replace(/[-_]+/g, ' ');
    const mdTable = [
      `### ${baseName}`,
      '',
      ...(rules.length > 0 ? rules.map((r) => `- ${r}`) : [trimmed.slice(0, 3000)]),
    ].join('\n');

    const rawCat = catIdx >= 0 ? (firstRow[catIdx] || '').toLowerCase() : '';
    const category = rawCat
      ? resolveValidSectionCategory(rawCat, categories)
      : detectCategoryFromText(trimmed, categories);

    return {
      category,
      documentCode:
        (codeIdx >= 0 && firstRow[codeIdx]) || detectDocumentCodeFromText(trimmed, fileName),
      sectionCode: 'Sec. 1',
      sectionTitle: (titleIdx >= 0 && firstRow[titleIdx]) || baseName,
      summary: rules[0] || `Imported ${dataRows.length} structured policy rows from ${fileName}.`,
      keyRules: rules.join('\n'),
      searchKeywords: extractKeywordsFromContent(trimmed),
      fullMarkdown: mdTable,
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/m);
  const title =
    (headingMatch ? headingMatch[1].trim() : '') ||
    (preferredTitle && preferredTitle.trim()) ||
    (lines[0] && lines[0].length <= 130 ? lines[0].replace(/^#+\s*/, '') : '') ||
    fileName.replace(/\.(pdf|md|txt|csv|json)$/i, '').replace(/[-_]+/g, ' ');

  const bullets = lines
    .filter((l) => /^(?:[-*•]|\d+\.)\s+/.test(l))
    .map((l) => l.replace(/^(?:[-*•]|\d+\.)\s+/, '').trim())
    .filter((l) => l.length > 8)
    .slice(0, 10);

  const proseParagraphs = trimmed
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !/^#+\s+/.test(l) && !/^(?:[-*•]|\d+\.)\s+/.test(l))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((p) => p.length > 18 && p !== title);

  const fallbackSentenceRules =
    bullets.length > 0
      ? bullets
      : lines.filter((l) => l !== title && l.length > 18).slice(0, 6);

  const leadProse = proseParagraphs[0];
  const looksLikeHeaderOnly =
    Boolean(leadProse) && leadProse.length < 120 && !/[.!?]$/.test(leadProse);

  const summary =
    (leadProse && bullets.length > 0 && looksLikeHeaderOnly
      ? `${leadProse}: ${bullets[0]}`
      : leadProse
    )?.slice(0, 420) ||
    fallbackSentenceRules[0]?.slice(0, 420) ||
    title;

  const fullMarkdown = headingMatch
    ? trimmed
    : [
        `### ${title}`,
        '',
        ...lines.map((l) => (l === title ? '' : l)).filter(Boolean),
      ].join('\n');

  return {
    category: detectCategoryFromText(`${title}\n${trimmed}`, categories),
    documentCode: detectDocumentCodeFromText(trimmed, fileName),
    sectionCode: 'Sec. 1',
    sectionTitle: title.slice(0, 160),
    summary,
    keyRules: fallbackSentenceRules.join('\n'),
    searchKeywords: extractKeywordsFromContent(
      `${title} ${summary} ${fallbackSentenceRules.join(' ')}`
    ),
    fullMarkdown: fullMarkdown.slice(0, 15_000),
  };
}

export interface ParseKbFileOptions {
  mode?: 'ai-ocr' | 'local';
  offline?: boolean;
  categories?: TopicCategory[];
}

/**
 * Generates a clean, repository-ready Markdown file (with YAML frontmatter)
 * for any policy section or converted upload.
 */
export function buildPolicyMarkdownExport(sec: {
  documentCode: string;
  sectionCode: string;
  sectionTitle: string;
  category: string;
  effectiveDate?: string;
  policyStatus?: PolicyStatus;
  supersededBy?: string;
  summary: string;
  keyRules?: string[];
  verbatimClauses?: string[];
  fieldChecklist?: string[];
  fullMarkdown?: string;
}): string {
  const status = sec.policyStatus ?? 'active';
  const frontmatter = [
    '---',
    `document_code: "${sec.documentCode.replace(/"/g, '\\"')}"`,
    `section_code: "${sec.sectionCode.replace(/"/g, '\\"')}"`,
    `title: "${sec.sectionTitle.replace(/"/g, '\\"')}"`,
    `category: "${sec.category}"`,
    `effective_date: "${sec.effectiveDate || new Date().toISOString().slice(0, 10)}"`,
    `policy_status: "${status}"`,
    ...(sec.supersededBy ? [`superseded_by: "${sec.supersededBy.replace(/"/g, '\\"')}"`] : []),
    '---',
    '',
  ].join('\n');

  const bodyParts: string[] = [];
  if (sec.fullMarkdown && sec.fullMarkdown.trim()) {
    bodyParts.push(sec.fullMarkdown.trim());
  } else {
    bodyParts.push(`# ${sec.documentCode} — ${sec.sectionTitle}`);
    bodyParts.push('');
    bodyParts.push(sec.summary);
    if (sec.keyRules && sec.keyRules.length > 0) {
      bodyParts.push('');
      bodyParts.push('## Key Controlling Rules');
      bodyParts.push(...sec.keyRules.map((r) => `- ${r}`));
    }
  }

  if (sec.verbatimClauses && sec.verbatimClauses.length > 0) {
    bodyParts.push('');
    bodyParts.push('## Official Policy Text (Verbatim Clauses)');
    bodyParts.push(...sec.verbatimClauses.map((c) => `> "${c}"`));
  }

  if (sec.fieldChecklist && sec.fieldChecklist.length > 0) {
    bodyParts.push('');
    bodyParts.push('## Frontline Verification Checklist');
    bodyParts.push(...sec.fieldChecklist.map((c, idx) => `${idx + 1}. ${c}`));
  }

  return `${frontmatter}${bodyParts.join('\n')}\n`;
}

export function buildPolicySectionExport(sec: PolicySection): { fileName: string; markdown: string } {
  const slug = `${sec.documentCode}-${sec.sectionTitle}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return {
    fileName: `${slug || sec.id}.md`,
    markdown: buildPolicyMarkdownExport(sec),
  };
}

/**
 * Parses a browser `File` (`.pdf`, `.png`, `.jpg`, `.webp`, `.md`, `.txt`, `.csv`, `.json`)
 * into a structured policy draft ready for live preview, Markdown export & publishing in Admin.
 */
export async function parseUploadedKbFile(
  file: File,
  options: ParseKbFileOptions = {}
): Promise<ParsedKbDocumentPreview> {
  const categories = options.categories ?? DEFAULT_TOPIC_CATEGORIES;
  const extMatch = /\.([a-z0-9]+)$/i.exec(file.name);
  const ext = (extMatch?.[1] || 'txt').toLowerCase();
  const warnings: string[] = [];
  const ingestMode = options.mode ?? 'ai-ocr';

  const isPdf = ext === 'pdf' || file.type === 'application/pdf';
  const isImage =
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'webp' ||
    file.type.startsWith('image/');

  if (isPdf || isImage) {
    const ab = await file.arrayBuffer();
    const bytes = new Uint8Array(ab);
    const resolvedFileType: ParsedKbDocumentPreview['fileType'] = isPdf
      ? 'pdf'
      : ext === 'png'
        ? 'png'
        : ext === 'webp'
          ? 'webp'
          : 'jpg';
    const resolvedMime =
      file.type ||
      (resolvedFileType === 'pdf'
        ? 'application/pdf'
        : resolvedFileType === 'png'
          ? 'image/png'
          : resolvedFileType === 'webp'
            ? 'image/webp'
            : 'image/jpeg');

    // 1. Try cloud multimodal OCR endpoint when Smart Scan mode is enabled & online
    if (ingestMode === 'ai-ocr' && !options.offline && typeof fetch === 'function') {
      try {
        const b64 = uint8ToBase64(bytes);
        const res = await fetch('/api/admin/kb/convert-document', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name,
            mimeType: resolvedMime,
            base64: b64,
            mode: 'ai-ocr',
          }),
        });
        if (res.ok && !res.redirected && !res.headers.get('x-goog-iap-generated-response')) {
          const converted = (await res.json()) as {
            markdown: string;
            method: 'ai-multimodal' | 'local-pdf-fallback' | 'local-image-fallback';
            modelLabel: string;
            title: string;
            documentCode: string;
            sectionCode: string;
            effectiveDate: string;
            category: string;
            summary: string;
            keyRules: string[];
            verbatimClauses: string[];
            diagramNotes: string[];
            keywords: string[];
            pageCount?: number;
            warnings?: string[];
          };
          return {
            id: `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            fileName: file.name,
            fileType: resolvedFileType,
            sizeBytes: file.size,
            pageCount: converted.pageCount,
            conversionMethod: converted.method,
            conversionModelLabel: converted.modelLabel,
            diagramNotes: converted.diagramNotes || [],
            draft: {
              category: resolveValidSectionCategory(converted.category, categories),
              documentCode:
                converted.documentCode ||
                detectDocumentCodeFromText(converted.markdown || '', file.name),
              sectionCode: converted.sectionCode || 'Sec. 1',
              sectionTitle: converted.title || file.name.replace(/\.(pdf|png|jpe?g|webp)$/i, ''),
              effectiveDate: converted.effectiveDate || new Date().toISOString().slice(0, 10),
              policyStatus: 'active',
              supersedes: [],
              verbatimClauses: (converted.verbatimClauses || []).join('\n'),
              summary: converted.summary || '',
              keyRules: (converted.keyRules || []).join('\n'),
              searchKeywords: (converted.keywords || []).join(', '),
              fullMarkdown: converted.markdown || '',
            },
            warnings: converted.warnings || [],
          };
        }
      } catch {
        warnings.push('AI document scan unreachable; automatically fell back to fast local parser.');
      }
    }

    if (isPdf) {
      let extractedText = '';
      let extractedTitle: string | null = null;
      let pageCount = 1;

      try {
        const localRes = await extractPdfTextFromBytes(bytes);
        extractedText = localRes.text;
        extractedTitle = localRes.title;
        pageCount = localRes.pageCount;
      } catch {
        // Fallback to server-side Node zlib extraction if online
      }

      if (!extractedText.trim() && !options.offline && typeof fetch === 'function') {
        try {
          const b64 = uint8ToBase64(bytes);
          const res = await fetch('/api/admin/kb/extract-pdf', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileName: file.name, base64: b64 }),
          });
          if (res.ok) {
            const serverRes = (await res.json()) as {
              title?: string | null;
              text?: string;
              pageCount?: number;
            };
            extractedText = serverRes.text || '';
            extractedTitle = serverRes.title || extractedTitle;
            pageCount = serverRes.pageCount || pageCount;
          }
        } catch {
          // Offline or unreachable
        }
      }

      if (!extractedText.trim()) {
        warnings.push(
          'PDF appears to contain scanned images without a selectable text layer. Configure an online AI provider for Smart Scan OCR or paste key rules manually.'
        );
        extractedText = `# ${file.name.replace(/\.pdf$/i, '')}\n\nUploaded PDF policy (${(file.size / 1024).toFixed(1)} KB). Add summary and key controlling rules before publishing.`;
      }

      const draft = parseTextToPolicyDraft(file.name, extractedText, extractedTitle, categories);
      return {
        id: `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        fileName: file.name,
        fileType: 'pdf',
        sizeBytes: file.size,
        pageCount,
        conversionMethod: 'local-pdf-fallback',
        conversionModelLabel: 'Fast Local PDF Parser',
        draft: {
          ...draft,
          effectiveDate: new Date().toISOString().slice(0, 10),
          policyStatus: 'active',
          supersedes: [],
          verbatimClauses: draft.keyRules.split('\n').slice(0, 2).join('\n'),
        },
        warnings,
      };
    }

    const baseTitle = file.name.replace(/\.(png|jpe?g|webp)$/i, '').replace(/[-_]+/g, ' ').trim();
    warnings.push(
      'Image OCR & diagram transcription requires Smart Scan (AI) mode while online with a cloud provider configured. Edit fields below or re-upload online.'
    );
    return {
      id: `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: file.name,
      fileType: resolvedFileType,
      sizeBytes: file.size,
      conversionMethod: 'local-image-fallback',
      conversionModelLabel: 'Local Image Fallback',
      draft: {
        category: detectCategoryFromText(baseTitle, categories),
        documentCode: detectDocumentCodeFromText(baseTitle, file.name),
        sectionCode: 'Sec. 1',
        sectionTitle: baseTitle || 'Uploaded Policy Image',
        effectiveDate: new Date().toISOString().slice(0, 10),
        policyStatus: 'active',
        supersedes: [],
        verbatimClauses: '',
        summary: `Uploaded policy diagram/image (${file.name}).`,
        keyRules: '',
        searchKeywords: extractKeywordsFromContent(baseTitle),
        fullMarkdown: `# ${baseTitle || 'Uploaded Policy Image'}\n\nUploaded image: \`${file.name}\`.`,
      },
      warnings,
    };
  }

  const text = await file.text();
  const fileType = (['md', 'txt', 'csv', 'json'].includes(ext) ? ext : 'txt') as
    | 'md'
    | 'txt'
    | 'csv'
    | 'json';
  const draft = parseTextToPolicyDraft(file.name, text, null, categories);

  return {
    id: `stage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    fileName: file.name,
    fileType,
    sizeBytes: file.size,
    conversionMethod: 'local-text',
    conversionModelLabel: 'Structured Text/MD Parser',
    draft: {
      ...draft,
      effectiveDate: new Date().toISOString().slice(0, 10),
      policyStatus: 'active',
      supersedes: [],
      verbatimClauses: draft.keyRules.split('\n').slice(0, 2).join('\n'),
    },
    warnings,
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}
