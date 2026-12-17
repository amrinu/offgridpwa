import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Scans a raw JSON string in a single pass (respecting string literals & escapes)
 * and throws a 400 error if nesting exceeds `maxDepth`.
 */
function assertJsonDepth(raw: string, maxDepth: number): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c /* \ */) {
        escaped = true;
      } else if (ch === 0x22 /* " */) {
        inString = false;
      }
      continue;
    }
    if (ch === 0x22 /* " */) {
      inString = true;
    } else if (ch === 0x7b /* { */ || ch === 0x5b /* [ */) {
      depth += 1;
      if (depth > maxDepth) {
        throw Object.assign(
          new Error(`JSON nesting depth exceeds maximum limit of ${maxDepth}.`),
          { statusCode: 400 }
        );
      }
    } else if (ch === 0x7d /* } */ || ch === 0x5d /* ] */) {
      if (depth > 0) depth -= 1;
    }
  }
}

/**
 * Parses JSON safely with nesting-depth enforcement and automatic stripping of
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
export function parseSafeJson(raw: string, opts?: { maxDepth?: number }): unknown {
  const maxDepth = opts?.maxDepth ?? 32;
  assertJsonDepth(raw, maxDepth);
  return JSON.parse(raw, (key, value) => {
    if (DANGEROUS_KEYS.has(key)) return undefined;
    return value;
  });
}

/**
 * Atomically writes a private state file with 0700 parent dir, unpredictable random
 * temp name, exclusive creation (`wx`), and 0600 permissions.
 */
export function writeFileAtomicPrivate(filePath: string, data: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suffix = crypto.randomBytes(8).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${suffix}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

/**
 * Sanitizes a value intended for HTTP response header emission (e.g. version / build ID),
 * stripping CR/LF/control or non-token characters so header injection or ERR_INVALID_CHAR cannot occur.
 */
export function safeHeaderToken(raw: string, fallback: string, maxLen = 64): string {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9._+-]/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}
