import type {
  ChatTurnTelemetry,
  CitationRef,
  HybridChatApiRequest,
} from '../types';
import { inspectApiAuthFailure } from '../auth/session';

export interface HybridTurnResult {
  answerMarkdown: string;
  citations: CitationRef[];
  followUpPrompts: string[];
  telemetry: ChatTurnTelemetry;
}

const FIRST_BYTE_TIMEOUT_MS = 6_000;
const TOTAL_STREAM_TIMEOUT_MS = 20_000;

export async function streamHybridCloudChat(params: {
  payload: HybridChatApiRequest;
  onToken: (content: string, delta: string) => void;
  signal?: AbortSignal;
}): Promise<HybridTurnResult> {
  const { payload, onToken, signal: externalSignal } = params;
  const ctrl = new AbortController();
  const onExternalAbort = () => ctrl.abort(externalSignal?.reason ?? new DOMException('Aborted by user', 'AbortError'));
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DOMException('Aborted by user', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let receivedFirstByte = false;
  const ttftTimer = setTimeout(() => {
    if (!receivedFirstByte) {
      ctrl.abort(new Error('Hybrid Cloud TTFT timeout'));
    }
  }, FIRST_BYTE_TIMEOUT_MS);

  const overallTimer = setTimeout(() => {
    ctrl.abort(new Error('Hybrid Cloud stream timeout'));
  }, TOTAL_STREAM_TIMEOUT_MS);

  try {
    const res = await fetch('/api/chat/hybrid', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });

    if (
      !res.ok ||
      res.redirected ||
      res.headers.get('x-goog-iap-generated-response') ||
      !res.body
    ) {
      await inspectApiAuthFailure(res);
      throw new Error(`Hybrid Cloud HTTP ${res.status}`);
    }

    receivedFirstByte = true;
    clearTimeout(ttftTimer);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: HybridTurnResult | null = null;

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') return;

      let evt:
        | { type: 'delta'; delta: string; content: string }
        | ({ type: 'done' } & HybridTurnResult)
        | { type: 'error'; message: string };
      try {
        evt = JSON.parse(jsonStr);
      } catch {
        // Ignore malformed or partial non-JSON SSE frame safely
        return;
      }

      if (evt.type === 'delta') {
        onToken(evt.content, evt.delta);
      } else if (evt.type === 'done') {
        finalResult = {
          answerMarkdown: evt.answerMarkdown,
          citations: evt.citations,
          followUpPrompts: evt.followUpPrompts,
          telemetry: evt.telemetry,
        };
      } else if (evt.type === 'error') {
        throw new Error(evt.message || 'Hybrid Cloud stream error');
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          processLine(line);
        }
      }

      if (buffer.trim()) {
        processLine(buffer);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }

    if (!finalResult) {
      throw new Error('Incomplete Hybrid Cloud stream');
    }

    return finalResult;
  } finally {
    clearTimeout(ttftTimer);
    clearTimeout(overallTimer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
