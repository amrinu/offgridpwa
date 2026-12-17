import zlib from 'node:zlib';
import { DEFAULT_TOPIC_CATEGORIES, resolveValidSectionCategory } from '../src/data/knowledgePack';
import {
  detectCategoryFromText,
  detectDocumentCodeFromText,
  parseTextToPolicyDraft,
} from '../src/lib/documentParser';
import { extractPdfTextFromBytes } from '../src/lib/pdfTextExtractor';
import type { TopicCategory } from '../src/types';
import {
  createCloudMultimodalGenerator,
  formatPublicCloudModelLabel,
  resolveAiProviderConfig,
  type CloudMultimodalGenerateFn,
} from './aiProvider';
import { defaultLogger } from './logger';

export const MAX_CONVERT_BINARY_BYTES = 10 * 1024 * 1024; // 10 MiB raw PDF/image limit
const MAX_PDF_INFLATE_BYTES = 8 * 1024 * 1024;

const ALLOWED_MIME_TYPES: Record<string, string> = {
  'application/pdf': 'application/pdf',
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/webp': 'image/webp',
};

export interface ConvertedDocumentResult {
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
  warnings: string[];
}

async function nodeInflatePdfStream(bytes: Uint8Array): Promise<Uint8Array | null> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    return new Uint8Array(zlib.inflateSync(buf, { maxOutputLength: MAX_PDF_INFLATE_BYTES }));
  } catch {
    try {
      return new Uint8Array(zlib.inflateRawSync(buf, { maxOutputLength: MAX_PDF_INFLATE_BYTES }));
    } catch {
      return null;
    }
  }
}

function normalizeMimeType(rawMime: unknown, fileName: string): string | null {
  if (typeof rawMime === 'string' && rawMime.trim()) {
    const clean = rawMime.trim().toLowerCase().split(';')[0];
    if (ALLOWED_MIME_TYPES[clean]) return ALLOWED_MIME_TYPES[clean];
  }
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

function stripBase64Prefix(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(',');
  if (trimmed.startsWith('data:') && commaIdx > 0) {
    return trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  }
  return trimmed.replace(/\s+/g, '');
}

function normalizeStringList(raw: unknown, maxItems = 12): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean)
    .slice(0, maxItems);
}

function normalizeIsoDate(raw: unknown): string {
  if (typeof raw === 'string') {
    const m = raw.trim().match(/(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  return new Date().toISOString().slice(0, 10);
}

function parseMultimodalJsonResponse(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Fall through
      }
    }
  }
  return null;
}

function buildMultimodalOcrPrompt(categories: TopicCategory[]): string {
  const catList = categories.map((c) => `"${c.id}" (${c.label})`).join(', ');
  return `You are an Enterprise Policy & Operations Digitization Specialist.
Perform full OCR on this PDF or image policy document (including scanned pages, tables, approval matrices, organizational hierarchies, flowcharts, and diagrams).
Return STRICT valid JSON with the following exact keys:
{
  "title": "Concise official policy or procedure title",
  "documentCode": "Official document reference code e.g. POL-2026-04 or SOP-12",
  "sectionCode": "Primary section reference e.g. Sec. 4.1",
  "effectiveDate": "YYYY-MM-DD effective date if stated, otherwise today's date",
  "category": "Exactly one category ID from: ${catList}",
  "summary": "2-3 sentence executive summary preserving exact amounts, deadlines, thresholds, and mandatory approvals",
  "keyRules": ["Up to 8 concise controlling rules preserving exact numbers and dates"],
  "verbatimClauses": ["Up to 4 exact word-for-word official policy clauses copied verbatim from the document"],
  "diagramNotes": ["Structured textual descriptions of any flowcharts, tables, approval chains, or diagrams"],
  "keywords": ["Up to 14 relevant search keywords in the document's language"],
  "markdown": "Clean, complete, well-structured Markdown transcription of the entire document, converting tables to Markdown tables and flowcharts into numbered workflows"
}`;
}

export interface DocumentConverterService {
  convertDocument: (input: {
    fileName: string;
    mimeType?: string;
    base64: string;
    mode?: 'ai-ocr' | 'local';
    categories?: TopicCategory[];
  }) => Promise<ConvertedDocumentResult>;
}

export function createDocumentConverter(
  options: {
    env?: NodeJS.ProcessEnv;
    multimodalFn?: CloudMultimodalGenerateFn;
    getCategories?: () => TopicCategory[];
  } = {}
): DocumentConverterService {
  const env = options.env ?? process.env;
  const aiConfig = resolveAiProviderConfig(env);
  const multimodalFn = options.multimodalFn ?? createCloudMultimodalGenerator(aiConfig, env);
  const canTryCloudOcr = Boolean(options.multimodalFn) || aiConfig.cloudAvailable;

  return {
    convertDocument: async (input) => {
      const categories =
        input.categories && input.categories.length > 0
          ? input.categories
          : options.getCategories?.() ?? DEFAULT_TOPIC_CATEGORIES;
      const fileName = (input.fileName || 'uploaded-policy.pdf').trim().slice(0, 180);
      const mimeType = normalizeMimeType(input.mimeType, fileName);
      if (!mimeType) {
        throw Object.assign(
          new Error('Unsupported file type. Allowed formats: PDF, PNG, JPG, WEBP.'),
          { statusCode: 400 }
        );
      }

      const cleanB64 = stripBase64Prefix(input.base64 || '');
      if (!cleanB64) {
        throw Object.assign(new Error('Missing base64 document payload.'), { statusCode: 400 });
      }

      const bytesBuf = Buffer.from(cleanB64, 'base64');
      if (bytesBuf.byteLength === 0) {
        throw Object.assign(new Error('Empty document payload.'), { statusCode: 400 });
      }
      if (bytesBuf.byteLength > MAX_CONVERT_BINARY_BYTES) {
        throw Object.assign(
          new Error('Document exceeds 10 MiB maximum size for AI OCR & Diagram conversion.'),
          { statusCode: 413 }
        );
      }

      const warnings: string[] = [];

      // 1. Try cloud multimodal OCR when mode !== 'local' and provider is configured
      if (input.mode !== 'local' && canTryCloudOcr) {
        const abortCtrl = new AbortController();
        const timer = setTimeout(() => abortCtrl.abort(), 18_000);
        try {
          const ocrRes = await multimodalFn({
            mimeType,
            base64Data: cleanB64,
            fileName,
            prompt: buildMultimodalOcrPrompt(categories),
            signal: abortCtrl.signal,
          });

          const parsed = parseMultimodalJsonResponse(ocrRes.text);
          const providerKind =
            aiConfig.activeProvider === 'offline-only' ? 'gemini' : aiConfig.activeProvider;
          const modelLabel = formatPublicCloudModelLabel(providerKind, ocrRes.modelVersion);

          if (parsed) {
            const markdown =
              typeof parsed.markdown === 'string' && parsed.markdown.trim()
                ? parsed.markdown.trim().slice(0, 16_000)
                : '';
            const rawCat =
              typeof parsed.category === 'string' ? parsed.category.trim().toLowerCase() : '';
            const category = categories.some((c) => c.id === rawCat)
              ? rawCat
              : detectCategoryFromText(
                  `${parsed.title || ''} ${parsed.summary || ''} ${markdown}`,
                  categories
                );
            const documentCode =
              typeof parsed.documentCode === 'string' && parsed.documentCode.trim()
                ? parsed.documentCode.trim().slice(0, 140)
                : detectDocumentCodeFromText(markdown, fileName);
            const title =
              typeof parsed.title === 'string' && parsed.title.trim()
                ? parsed.title.trim().slice(0, 180)
                : fileName.replace(/\.(pdf|png|jpe?g|webp)$/i, '');
            const sectionCode =
              typeof parsed.sectionCode === 'string' && parsed.sectionCode.trim()
                ? parsed.sectionCode.trim().slice(0, 80)
                : 'Sec. 1';
            const keyRules = normalizeStringList(parsed.keyRules, 10);
            const verbatimClauses = normalizeStringList(parsed.verbatimClauses, 6);
            const diagramNotes = normalizeStringList(parsed.diagramNotes, 8);
            const keywords = normalizeStringList(parsed.keywords, 18).map((k) => k.toLowerCase());
            const summary =
              typeof parsed.summary === 'string' && parsed.summary.trim()
                ? parsed.summary.trim().slice(0, 900)
                : keyRules[0] || title;

            const finalMarkdown =
              markdown ||
              [
                `# ${documentCode} — ${title}`,
                '',
                summary,
                '',
                ...(keyRules.length > 0
                  ? ['## Key Controlling Rules', ...keyRules.map((r) => `- ${r}`), '']
                  : []),
                ...(verbatimClauses.length > 0
                  ? [
                      '## Official Verbatim Clauses',
                      ...verbatimClauses.map((v) => `> "${v}"`),
                      '',
                    ]
                  : []),
                ...(diagramNotes.length > 0
                  ? [
                      '## Diagrams, Tables & Workflow Notes',
                      ...diagramNotes.map((d) => `- ${d}`),
                    ]
                  : []),
              ].join('\n');

            return {
              markdown: finalMarkdown,
              method: 'ai-multimodal',
              modelLabel,
              title,
              documentCode,
              sectionCode,
              effectiveDate: normalizeIsoDate(parsed.effectiveDate),
              category: resolveValidSectionCategory(category, categories),
              summary,
              keyRules: keyRules.length > 0 ? keyRules : [summary],
              verbatimClauses,
              diagramNotes,
              keywords,
              warnings,
            };
          }

          const draft = parseTextToPolicyDraft(fileName, ocrRes.text, null, categories);
          return {
            markdown: ocrRes.text.slice(0, 16_000),
            method: 'ai-multimodal',
            modelLabel,
            title: draft.sectionTitle,
            documentCode: draft.documentCode,
            sectionCode: draft.sectionCode,
            effectiveDate: new Date().toISOString().slice(0, 10),
            category: draft.category,
            summary: draft.summary,
            keyRules: draft.keyRules.split('\n').filter(Boolean),
            verbatimClauses: [],
            diagramNotes: [],
            keywords: draft.searchKeywords
              .split(/[,;\n]+/)
              .map((k) => k.trim().toLowerCase())
              .filter(Boolean),
            warnings,
          };
        } catch (err) {
          defaultLogger.warn('document_converter_cloud_error', { error: err });
          warnings.push(
            'Cloud AI OCR temporarily unavailable; fell back automatically to local parser.'
          );
        } finally {
          clearTimeout(timer);
        }
      }

      // 2. Graceful Local Pure-TS Fallback
      if (mimeType === 'application/pdf') {
        const extracted = await extractPdfTextFromBytes(
          new Uint8Array(bytesBuf),
          nodeInflatePdfStream
        );
        const text =
          extracted.text.trim() ||
          `# ${fileName.replace(/\.pdf$/i, '')}\n\nScanned PDF (${(bytesBuf.byteLength / 1024).toFixed(1)} KB). Review or paste key rules manually when cloud OCR is unavailable.`;
        if (!extracted.text.trim()) {
          warnings.push(
            'PDF contains no selectable text layer (scanned image). Configure a cloud AI provider (Gemini API, Vertex AI, or OpenAI-compatible) for automatic scanned-page OCR.'
          );
        }
        const draft = parseTextToPolicyDraft(fileName, text, extracted.title, categories);
        const keyRules = draft.keyRules.split('\n').filter(Boolean);
        return {
          markdown: draft.fullMarkdown,
          method: 'local-pdf-fallback',
          modelLabel: 'Local Pure-TS PDF Extractor',
          title: draft.sectionTitle,
          documentCode: draft.documentCode,
          sectionCode: draft.sectionCode,
          effectiveDate: new Date().toISOString().slice(0, 10),
          category: draft.category,
          summary: draft.summary,
          keyRules: keyRules.length > 0 ? keyRules : [draft.summary],
          verbatimClauses: keyRules.slice(0, 2),
          diagramNotes: [],
          keywords: draft.searchKeywords
            .split(/[,;\n]+/)
            .map((k) => k.trim().toLowerCase())
            .filter(Boolean),
          pageCount: extracted.pageCount,
          warnings,
        };
      }

      const baseTitle = fileName
        .replace(/\.(png|jpe?g|webp)$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      warnings.push(
        'Image OCR requires an online cloud AI provider. Add summary and controlling rules below or configure AI_PROVIDER.'
      );
      return {
        markdown: `# ${baseTitle || 'Uploaded Policy Image'}\n\nImage attachment (\`${fileName}\`, ${(bytesBuf.byteLength / 1024).toFixed(1)} KB).`,
        method: 'local-image-fallback',
        modelLabel: 'Local Image Fallback',
        title: baseTitle || 'Uploaded Policy Image',
        documentCode: detectDocumentCodeFromText(baseTitle, fileName),
        sectionCode: 'Sec. 1',
        effectiveDate: new Date().toISOString().slice(0, 10),
        category: detectCategoryFromText(baseTitle, categories),
        summary: `Uploaded policy diagram/image (${fileName}). Edit rules below or re-scan with cloud AI enabled.`,
        keyRules: [`Verify visual diagram rules from ${fileName} before publishing.`],
        verbatimClauses: [],
        diagramNotes: [`Image file staged locally: ${fileName}`],
        keywords: baseTitle
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 3)
          .slice(0, 10),
        warnings,
      };
    },
  };
}
