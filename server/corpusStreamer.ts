import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { KbManifest, PolicySection, ShardMetadata, TopicCategory } from '../src/types';
import { loadKnowledgePack, type LoadedKnowledgePack, type RawVaultDocument } from './packLoader';

const CHUNK_SIZE = 65_536; // 64 KB streaming chunks
const TEXT_SEGMENT_CHARS = 12_000;

export interface CorpusPackStreamer {
  readonly shardCount: number;
  readonly fastPackBytes: number;
  readonly baselineTotalVaultBytes: number;
  readonly avgShardBytes: number;
  readonly packName: string;
  readonly packVersion: string;
  getFastPackBuffer: (sectionsOverride?: PolicySection[]) => Buffer;
  getShardBuffer: (shardId: number, shardRevision?: number) => Buffer;
  buildKbManifest: (shardRevisions?: Record<number, number>) => KbManifest;
}

export function createCorpusPackStreamer(
  pack: LoadedKnowledgePack = loadKnowledgePack()
): CorpusPackStreamer {
  const categories: TopicCategory[] =
    pack.categories.length > 0
      ? pack.categories
      : [
          {
            id: 'general',
            label: 'General Policies',
            shortLabel: 'General',
            description: 'Organization policies and procedures',
          },
        ];

  const shardSpecs = categories.map((cat, idx) => {
    const docsInCat = pack.vaultDocuments.filter((d) => d.category === cat.id);
    return {
      shardId: idx,
      categoryId: cat.id,
      title: `${cat.label} Full-Text Pack`,
      shortLabel: cat.shortLabel || cat.label,
      coverageSummary: `${cat.description || cat.label} (${docsInCat.length} ${docsInCat.length === 1 ? 'document' : 'documents'})`,
      docs: docsInCat,
    };
  });

  const shardCount = shardSpecs.length;
  const shardBufferCache = new Map<string, Buffer>();

  const buildFastPackBuffer = (sections: PolicySection[]): Buffer => {
    const lines: string[] = [];
    lines.push(
      JSON.stringify({
        packHeader: 'OFFGRIDPWA-FAST-CORE-INDEX',
        version: pack.packVersion,
        title: `${pack.packName} (${sections.length} Sections)`,
        coverageSummary: `All ${shardCount} Topic Categories · Active & Audit Index`,
        offlineReady: true,
      })
    );

    for (const sec of sections) {
      lines.push(
        JSON.stringify({
          recordId: `IDX-${sec.id.toUpperCase()}`,
          dateOrStatus: sec.effectiveDate,
          category: sec.categoryLabel,
          sizeLabel: (sec.policyStatus ?? 'active').toUpperCase(),
          documentHeading: `${sec.documentCode} (${sec.sectionCode}) — ${sec.sectionTitle}`,
          summaryNote: sec.summary,
          verbatimClauses: sec.verbatimClauses ?? [],
          keyRules: sec.keyRules,
          fieldChecklist: sec.fieldChecklist,
          exceptionsAndEdgeCases: sec.exceptionsAndEdgeCases,
        })
      );
    }

    return Buffer.from(lines.join('\n') + '\n', 'utf8');
  };

  const buildTopicalShardBuffer = (shardId: number, shardRevision = 1): Buffer => {
    const safeId = Math.max(0, Math.min(shardSpecs.length - 1, shardId));
    const cacheKey = `${safeId}:r${shardRevision}`;
    const cached = shardBufferCache.get(cacheKey);
    if (cached) return cached;

    const spec = shardSpecs[safeId];
    const docs: RawVaultDocument[] = spec.docs;
    const totalChars = docs.reduce((sum, d) => sum + (d.charCount || d.fullText.length), 0);

    const lines: string[] = [];
    lines.push(
      JSON.stringify({
        packHeader: `OFFGRIDPWA-SHARD-${String(spec.shardId).padStart(2, '0')}`,
        version: `${pack.packVersion}-r${shardRevision}`,
        shardRevision,
        category: spec.categoryId,
        coverageSummary: spec.coverageSummary,
        title: spec.title,
        documentCount: docs.length,
        totalChars,
        offlineReady: true,
      })
    );

    // Compact index header records first so OPFS head-slice reads (32 KB) inspect every document cleanly
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      const matchingSection = pack.sections.find((s) => s.documentCode === doc.documentCode);
      const chars = doc.charCount || doc.fullText.length;
      lines.push(
        JSON.stringify({
          recordId: `FG-S${spec.shardId}-DOC-${String(i + 1).padStart(2, '0')}`,
          dateOrStatus: `${doc.effectiveDate} · ${(doc.policyStatus || 'active').toUpperCase()}`,
          category: doc.categoryLabel,
          sizeLabel: `${Math.max(1, Math.round(chars / 1000))}k chars`,
          documentHeading: `${doc.documentCode} — ${doc.documentTitle}`,
          summaryNote:
            matchingSection?.summary ||
            `Knowledge Pack document (${doc.sourceFile}, ${chars.toLocaleString()} characters).`,
          sourceFile: doc.sourceFile,
          policyStatus: doc.policyStatus,
          ...(doc.supersededBy ? { supersededBy: doc.supersededBy } : {}),
        })
      );
    }

    // Complete segmented full text for lossless offline storage
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      const text = doc.fullText || '';
      const totalParts = Math.max(1, Math.ceil(text.length / TEXT_SEGMENT_CHARS));
      for (let part = 0; part < totalParts; part += 1) {
        const slice = text.slice(part * TEXT_SEGMENT_CHARS, (part + 1) * TEXT_SEGMENT_CHARS);
        lines.push(
          JSON.stringify({
            fullTextSegment: true,
            documentCode: doc.documentCode,
            sourceFile: doc.sourceFile,
            policyStatus: doc.policyStatus,
            partIndex: part + 1,
            totalParts,
            text: slice,
          })
        );
      }
    }

    const buf = Buffer.from(lines.join('\n') + '\n', 'utf8');
    if (shardBufferCache.size > 64) {
      shardBufferCache.clear();
    }
    shardBufferCache.set(cacheKey, buf);
    return buf;
  };

  const baselineFastPack = buildFastPackBuffer(pack.sections);
  const baselineShards = shardSpecs.map((s) => buildTopicalShardBuffer(s.shardId, 1));
  const baselineTotalVaultBytes = baselineShards.reduce((sum, b) => sum + b.byteLength, 0);

  return {
    shardCount,
    fastPackBytes: baselineFastPack.byteLength,
    baselineTotalVaultBytes,
    avgShardBytes: Math.round(baselineTotalVaultBytes / Math.max(1, shardCount)),
    packName: pack.packName,
    packVersion: pack.packVersion,

    getFastPackBuffer: (sectionsOverride?: PolicySection[]) =>
      sectionsOverride ? buildFastPackBuffer(sectionsOverride) : baselineFastPack,

    getShardBuffer: (shardId: number, shardRevision = 1) =>
      buildTopicalShardBuffer(shardId, shardRevision),

    buildKbManifest: (shardRevisions: Record<number, number> = {}): KbManifest => {
      const shards: ShardMetadata[] = shardSpecs.map((s) => {
        const rev = shardRevisions[s.shardId] ?? 1;
        const buf = buildTopicalShardBuffer(s.shardId, rev);
        const sha256Prefix = crypto
          .createHash('sha256')
          .update(buf)
          .digest('hex')
          .slice(0, 16);
        return {
          shardId: s.shardId,
          categoryId: s.categoryId,
          fileName: `shard-${String(s.shardId).padStart(2, '0')}.ogpack`,
          title: s.title,
          shortLabel: s.shortLabel,
          coverageSummary: s.coverageSummary,
          byteLength: buf.byteLength,
          recordCount: s.docs.length,
          revision: rev,
          sha256Prefix,
        };
      });

      const maxRev = Math.max(1, ...Object.values(shardRevisions));
      const totalCorpusBytes = shards.reduce((sum, s) => sum + s.byteLength, 0);

      return {
        version: `${pack.packVersion}-r${maxRev}`,
        corpusTitle: `${pack.packName} (${pack.vaultDocuments.length} Documents)`,
        fastPackBytes: baselineFastPack.byteLength,
        totalCorpusBytes,
        shardCount,
        shardBytes: Math.round(totalCorpusBytes / Math.max(1, shardCount)),
        categoriesCovered: categories.map((c) => c.label),
        shards,
      };
    },
  };
}

function parseByteRange(
  rangeHeader: string | undefined,
  totalBytes: number
): { start: number; end: number } | 'invalid' | null {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }
  const spec = rangeHeader.slice('bytes='.length).trim();
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return 'invalid';

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return 'invalid';

  let start: number;
  let end: number;

  if (!startStr) {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return 'invalid';
    start = Math.max(0, totalBytes - suffixLen);
    end = totalBytes - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalBytes - 1;
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalBytes ||
    end < start
  ) {
    return 'invalid';
  }

  return { start, end: Math.min(end, totalBytes - 1) };
}

export function streamBufferPack(
  res: ServerResponse,
  payload: Buffer,
  label: string,
  options: { method?: string; headers?: IncomingHttpHeaders } = {}
): void {
  const totalBytes = payload.byteLength;
  const shaPrefix = crypto
    .createHash('sha256')
    .update(payload)
    .digest('hex')
    .slice(0, 16);

  const rawRange = options.headers?.range;
  const rangeVal = Array.isArray(rawRange) ? rawRange[0] : rawRange;
  const parsedRange = parseByteRange(rangeVal, totalBytes);

  if (parsedRange === 'invalid') {
    res.writeHead(416, {
      'Content-Range': `bytes */${totalBytes}`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  const start = parsedRange ? parsedRange.start : 0;
  const end = parsedRange ? parsedRange.end : totalBytes - 1;
  const sliceLength = end - start + 1;
  const statusCode = parsedRange ? 206 : 200;

  const responseHeaders: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(sliceLength),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-OffgridPWA-Pack-Verified': '1',
    'X-OffgridPWA-Pack-Label': label,
    'X-Shard-Sha256': shaPrefix,
  };
  if (parsedRange) {
    responseHeaders['Content-Range'] = `bytes ${start}-${end}/${totalBytes}`;
  }

  res.writeHead(statusCode, responseHeaders);

  if (options.method === 'HEAD') {
    res.end();
    return;
  }

  let offset = start;
  let remaining = sliceLength;

  const stream = new Readable({
    read() {
      if (remaining <= 0) {
        this.push(null);
        return;
      }
      const toSend = Math.min(CHUNK_SIZE, remaining);
      const chunk = payload.subarray(offset, offset + toSend);
      offset += toSend;
      remaining -= toSend;
      this.push(chunk);
    },
  });

  res.on('close', () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  });

  stream.pipe(res);
}
