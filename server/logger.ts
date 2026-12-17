/**
 * Structured single-line JSON operational logger with automatic secret & credential redaction.
 * Controlled via `LOG_LEVEL=debug|info|warn|error|silent` (defaults to `info`, or `warn` in test).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

const SENSITIVE_KEY_RE =
  /(secret|token|password|passwd|authorization|cookie|api[-_]?key|private[-_]?key|credential|verifier|session[-_]?id)/i;

function resolveLogLevel(env: NodeJS.ProcessEnv = process.env): LogLevel {
  const raw = (env.LOG_LEVEL || '').trim().toLowerCase();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' || raw === 'silent') {
    return raw;
  }
  if (env.NODE_ENV === 'test') return 'warn';
  return 'info';
}

const INLINE_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\b(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s/]+@/gi, '$1[REDACTED]@'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_TOKEN]'],
  [/([?&](?:api[_-]?key|access[_-]?token|token|secret|password)=)[^&\s]+/gi, '$1[REDACTED]'],
];

function scrubLogString(raw: string, maxLen: number): string {
  let out = raw.replace(/[\r\n]/g, ' ');
  for (const [pattern, replacement] of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.slice(0, maxLen);
}

function redactValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    return scrubLogString(value.message, 320);
  }
  if (typeof value === 'string') {
    return scrubLogString(value, 400);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (depth >= 8) {
    return '[TRUNCATED]';
  }
  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactValue(v, seen, depth + 1);
    }
  }
  return out;
}

export function redactLogFields(
  fields?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!fields) return undefined;
  return redactValue(fields, new WeakSet<object>(), 0) as Record<string, unknown>;
}

export interface Logger {
  debug: (event: string, fields?: Record<string, unknown>) => void;
  info: (event: string, fields?: Record<string, unknown>) => void;
  warn: (event: string, fields?: Record<string, unknown>) => void;
  error: (event: string, fields?: Record<string, unknown>) => void;
}

export function createLogger(
  scope = 'offgridpwa',
  env: NodeJS.ProcessEnv = process.env
): Logger {
  const minRank = LEVEL_RANK[resolveLogLevel(env)];

  const emit = (level: Exclude<LogLevel, 'silent'>, event: string, fields?: Record<string, unknown>) => {
    if (LEVEL_RANK[level] < minRank) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      service: 'offgridpwa',
      scope,
      event,
      ...(fields ? redactLogFields(fields) : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

export const defaultLogger = createLogger('server');
