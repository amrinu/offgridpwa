/**
 * Zero-Dependency Real PDF Text Extractor (`src/lib/pdfTextExtractor.ts`)
 * Supports uncompressed and `/FlateDecode` compressed PDF content streams,
 * `Tj`/`TJ`/`'`/`"` text operators, literal/octal/hex/UTF-16BE strings,
 * `ToUnicode` CMap tables, and `/Info` `/Title` metadata.
 * Works identically in modern browsers (via `DecompressionStream`) and Node.js.
 */

export interface ExtractedPdfResult {
  title: string | null;
  text: string;
  pageCount: number;
  streamCount: number;
}

type InflateFn = (bytes: Uint8Array) => Promise<Uint8Array | null>;

function bytesToLatin1(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r' || next === '\n') {
      if (next === '\r' && raw[i + 1] === '\n') i += 1;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') {
        oct += raw[++i];
        if (raw[i + 1] >= '0' && raw[i + 1] <= '7') {
          oct += raw[++i];
        }
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else {
      out += next;
    }
  }
  // Check UTF-16BE BOM (\xFE\xFF)
  if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    let utf16 = '';
    for (let i = 2; i + 1 < out.length; i += 2) {
      utf16 += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
    }
    return utf16;
  }
  return out;
}

function decodePdfHexString(hex: string, cmap: Map<number, string>): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes: number[] = [];
  for (let i = 0; i < padded.length; i += 2) {
    bytes.push(parseInt(padded.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let utf16 = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      utf16 += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return utf16;
  }
  if (cmap.size > 0 && bytes.length % 2 === 0) {
    let mapped = '';
    let hits = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      const val = cmap.get(code);
      if (val !== undefined) {
        mapped += val;
        hits += 1;
      } else {
        mapped += String.fromCharCode(code);
      }
    }
    if (hits > 0) return mapped;
  }
  if (cmap.size > 0) {
    let mapped = '';
    let hits = 0;
    for (const b of bytes) {
      const val = cmap.get(b);
      if (val !== undefined) {
        mapped += val;
        hits += 1;
      } else {
        mapped += String.fromCharCode(b);
      }
    }
    if (hits > 0) return mapped;
  }
  let rawOut = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    rawOut += String.fromCharCode(...bytes.slice(i, i + chunkSize));
  }
  return rawOut;
}

function parseToUnicodeCmap(content: string, cmap: Map<number, string>): void {
  const bfCharBlocks = content.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const m of bfCharBlocks) {
    const pairs = m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const p of pairs) {
      const src = parseInt(p[1], 16);
      const dstHex = p[2];
      let dst = '';
      for (let i = 0; i + 3 < dstHex.length; i += 4) {
        dst += String.fromCharCode(parseInt(dstHex.slice(i, i + 4), 16));
      }
      if (!dst && dstHex.length >= 2) {
        dst = String.fromCharCode(parseInt(dstHex, 16));
      }
      if (dst) cmap.set(src, dst);
    }
  }

  const bfRangeBlocks = content.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const m of bfRangeBlocks) {
    const ranges = m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const r of ranges) {
      const start = parseInt(r[1], 16);
      const end = Math.min(start + 256, parseInt(r[2], 16));
      let dst = parseInt(r[3], 16);
      for (let code = start; code <= end; code += 1) {
        cmap.set(code, String.fromCharCode(dst));
        dst += 1;
      }
    }
  }
}

const MAX_INFLATED_STREAM_BYTES = 8 * 1024 * 1024; // 8 MiB per-stream zip-bomb ceiling
const MAX_TOTAL_INFLATED_BYTES = 16 * 1024 * 1024; // 16 MiB cumulative PDF ceiling
const MAX_PDF_STREAMS = 256;

async function browserInflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const fmt of ['deflate', 'deflate-raw'] as const) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream(fmt));
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          total += value.byteLength;
          if (total > MAX_INFLATED_STREAM_BYTES) {
            await reader.cancel();
            return null;
          }
          chunks.push(value);
        }
      }
      if (total > 0) {
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        return out;
      }
    } catch {
      // Try next format
    }
  }
  return null;
}

function extractTextFromContentStream(streamText: string, cmap: Map<number, string>): string[] {
  const lines: string[] = [];
  const btBlocks = streamText.matchAll(/\bBT\b([\s\S]*?)\bET\b/g);

  for (const block of btBlocks) {
    const body = block[1];
    let currentLine = '';
    const pushLine = () => {
      const trimmed = currentLine.replace(/\s+/g, ' ').trim();
      if (trimmed) lines.push(trimmed);
      currentLine = '';
    };

    let i = 0;
    const len = body.length;
    const operandStack: Array<string | number | Array<string | number>> = [];

    while (i < len) {
      const ch = body[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '%') {
        while (i < len && body[i] !== '\n' && body[i] !== '\r') i += 1;
        continue;
      }
      // Literal string (...)
      if (ch === '(') {
        let depth = 1;
        i += 1;
        let raw = '';
        while (i < len && depth > 0) {
          const c = body[i];
          if (c === '\\' && i + 1 < len) {
            raw += c + body[i + 1];
            i += 2;
            continue;
          }
          if (c === '(') depth += 1;
          else if (c === ')') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
          raw += c;
          i += 1;
        }
        operandStack.push(decodePdfLiteralString(raw));
        continue;
      }
      // Hex string <...> (not dictionary <<)
      if (ch === '<' && body[i + 1] !== '<') {
        const end = body.indexOf('>', i + 1);
        if (end === -1) break;
        const hex = body.slice(i + 1, end);
        operandStack.push(decodePdfHexString(hex, cmap));
        i = end + 1;
        continue;
      }
      // Array [...] for TJ
      if (ch === '[') {
        i += 1;
        const arr: Array<string | number> = [];
        while (i < len && body[i] !== ']') {
          const ac = body[i];
          if (/\s/.test(ac)) {
            i += 1;
            continue;
          }
          if (ac === '(') {
            let depth = 1;
            i += 1;
            let raw = '';
            while (i < len && depth > 0) {
              const c = body[i];
              if (c === '\\' && i + 1 < len) {
                raw += c + body[i + 1];
                i += 2;
                continue;
              }
              if (c === '(') depth += 1;
              else if (c === ')') {
                depth -= 1;
                if (depth === 0) {
                  i += 1;
                  break;
                }
              }
              raw += c;
              i += 1;
            }
            arr.push(decodePdfLiteralString(raw));
          } else if (ac === '<' && body[i + 1] !== '<') {
            const end = body.indexOf('>', i + 1);
            if (end === -1) break;
            arr.push(decodePdfHexString(body.slice(i + 1, end), cmap));
            i = end + 1;
          } else if (/[0-9.+-]/.test(ac)) {
            let numStr = '';
            while (i < len && /[0-9.+-]/.test(body[i])) {
              numStr += body[i++];
            }
            const num = Number(numStr);
            if (Number.isFinite(num)) arr.push(num);
          } else {
            i += 1;
          }
        }
        if (body[i] === ']') i += 1;
        operandStack.push(arr);
        continue;
      }
      // Number
      if (/[0-9.+-]/.test(ch)) {
        let numStr = '';
        while (i < len && /[0-9.+-]/.test(body[i])) numStr += body[i++];
        const num = Number(numStr);
        if (Number.isFinite(num)) operandStack.push(num);
        continue;
      }
      // Name /Font
      if (ch === '/') {
        let name = '/';
        i += 1;
        while (i < len && !/[\s()<>[\]{}/%]/.test(body[i])) name += body[i++];
        operandStack.push(name);
        continue;
      }
      // Operator token
      let op = '';
      while (i < len && !/[\s()<>[\]{}/%]/.test(body[i])) op += body[i++];
      if (!op) {
        i += 1;
        continue;
      }

      if (op === 'Tj') {
        const val = operandStack.pop();
        if (typeof val === 'string') currentLine += val;
        operandStack.length = 0;
      } else if (op === 'TJ') {
        const arr = operandStack.pop();
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (typeof item === 'string') {
              currentLine += item;
            } else if (typeof item === 'number' && item < -120) {
              if (!currentLine.endsWith(' ')) currentLine += ' ';
            }
          }
        }
        operandStack.length = 0;
      } else if (op === "'" || op === '"') {
        pushLine();
        const val = operandStack.pop();
        if (typeof val === 'string') currentLine += val;
        operandStack.length = 0;
      } else if (op === 'T*') {
        pushLine();
        operandStack.length = 0;
      } else if (op === 'Td' || op === 'TD') {
        const ty = Number(operandStack[operandStack.length - 1] ?? 0);
        if (Math.abs(ty) > 1.5 && currentLine.trim()) {
          pushLine();
        } else if (currentLine && !currentLine.endsWith(' ')) {
          currentLine += ' ';
        }
        operandStack.length = 0;
      } else if (op === 'Tm') {
        if (currentLine.trim()) pushLine();
        operandStack.length = 0;
      } else {
        operandStack.length = 0;
      }
    }

    pushLine();
  }

  return lines;
}

function cleanExtractedText(lines: string[]): string {
  const cleaned = lines
    .map((line) =>
      line
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((line) => line.length > 0 && /[A-Za-z0-9]/.test(line));

  // Merge broken short non-bullet lines gently while preserving paragraphs & bullets
  const merged: string[] = [];
  for (const line of cleaned) {
    const isHeadingOrBullet = /^(?:[-*•]|\d+\.|Sec\.|Section|POLICY|SOP|MEMORANDUM|SUBJECT|ARTICLE)/i.test(
      line
    );
    if (merged.length > 0 && !isHeadingOrBullet && merged[merged.length - 1].length < 48) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${line}`;
    } else {
      merged.push(line);
    }
  }
  return merged.join('\n').trim();
}

export async function extractPdfTextFromBytes(
  bytes: Uint8Array,
  customInflate?: InflateFn
): Promise<ExtractedPdfResult> {
  if (!bytes || bytes.byteLength < 8) {
    throw Object.assign(
      new Error('Uploaded file is empty or too small to be a valid PDF.'),
      { statusCode: 400 }
    );
  }

  const head = bytesToLatin1(bytes.subarray(0, Math.min(1024, bytes.byteLength)));
  if (!head.includes('%PDF-')) {
    throw Object.assign(
      new Error('File does not start with a valid %PDF- header.'),
      { statusCode: 400 }
    );
  }

  const rawLatin1 = bytesToLatin1(bytes);
  const titleMatch = /\/Title\s*\(([^)]{1,240})\)/.exec(rawLatin1);
  const title = titleMatch
    ? decodePdfLiteralString(titleMatch[1])
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : null;

  const pageMatches = rawLatin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 1;

  const inflateFn: InflateFn = customInflate ?? browserInflate;

  // Locate every `stream ... endstream` block and decode with cumulative resource limits
  const decodedStreams: string[] = [];
  const cmap = new Map<number, string>();
  let searchPos = 0;
  let processedStreams = 0;
  let totalDecodedBytes = 0;

  while (searchPos < rawLatin1.length && processedStreams < MAX_PDF_STREAMS) {
    const streamIdx = rawLatin1.indexOf('stream', searchPos);
    if (streamIdx === -1) break;
    const prevChar = streamIdx > 0 ? rawLatin1[streamIdx - 1] : '\n';
    if (/[a-zA-Z0-9_]/.test(prevChar)) {
      searchPos = streamIdx + 6;
      continue;
    }

    let dataStart = streamIdx + 6;
    if (rawLatin1[dataStart] === '\r' && rawLatin1[dataStart + 1] === '\n') {
      dataStart += 2;
    } else if (rawLatin1[dataStart] === '\n' || rawLatin1[dataStart] === '\r') {
      dataStart += 1;
    } else {
      searchPos = streamIdx + 6;
      continue;
    }

    const endIdx = rawLatin1.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    // Trim trailing CR/LF right before endstream
    let dataEnd = endIdx;
    while (dataEnd > dataStart && (rawLatin1[dataEnd - 1] === '\n' || rawLatin1[dataEnd - 1] === '\r')) {
      dataEnd -= 1;
    }

    const dictWindow = rawLatin1.slice(Math.max(0, streamIdx - 420), streamIdx);
    const isFlate = /\/FlateDecode\b/.test(dictWindow);
    const isImageXObj = /\/Subtype\s*\/Image\b/.test(dictWindow);

    if (!isImageXObj && dataEnd > dataStart) {
      processedStreams += 1;
      const slice = bytes.subarray(dataStart, dataEnd);
      let streamStr = '';
      if (isFlate) {
        const inflated = await inflateFn(slice);
        if (inflated) {
          if (totalDecodedBytes + inflated.byteLength > MAX_TOTAL_INFLATED_BYTES) {
            break;
          }
          totalDecodedBytes += inflated.byteLength;
          streamStr = bytesToLatin1(inflated);
        }
      } else {
        if (totalDecodedBytes + slice.byteLength > MAX_TOTAL_INFLATED_BYTES) {
          break;
        }
        totalDecodedBytes += slice.byteLength;
        streamStr = bytesToLatin1(slice);
      }

      if (streamStr) {
        if (streamStr.includes('beginbfchar') || streamStr.includes('beginbfrange')) {
          parseToUnicodeCmap(streamStr, cmap);
        }
        if (streamStr.includes('BT') && streamStr.includes('ET')) {
          decodedStreams.push(streamStr);
        }
      }
    }

    searchPos = endIdx + 9;
  }

  const allLines: string[] = [];
  for (const s of decodedStreams) {
    allLines.push(...extractTextFromContentStream(s, cmap));
  }

  const text = cleanExtractedText(allLines);
  return {
    title,
    text,
    pageCount,
    streamCount: decodedStreams.length,
  };
}
