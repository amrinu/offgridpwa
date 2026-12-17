/**
 * Pluggable Cloud AI Provider Abstraction (`server/aiProvider.ts`).
 *
 * Supports four clean operational modes via `AI_PROVIDER`:
 * 1. `offline-only`      — Zero cloud keys or network calls; clients answer 100% locally via Gemma 3.
 * 2. `gemini`            — Google Gemini API (`GEMINI_API_KEY`, works globally from any server/Docker host).
 * 3. `vertex`            — Google Cloud Vertex AI via Workload Identity / Metadata Server ADC (`GCP_PROJECT_ID`).
 * 4. `openai-compatible` — Any OpenAI-compatible API endpoint (`OPENAI_COMPAT_BASE_URL` + `OPENAI_COMPAT_API_KEY`:
 *                          OpenAI, Azure OpenAI, Ollama, vLLM, LiteLLM, Groq, OpenRouter, etc.).
 *
 * When `AI_PROVIDER=auto` (default), selects the first configured provider in order:
 * `openai-compatible` -> `gemini` -> `vertex` -> `offline-only`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AiProviderKind, AiProviderStatus } from '../src/types';

const execFileAsync = promisify(execFile);

export interface CloudStreamChunk {
  textDelta: string;
  candidatesTokenCount?: number;
  finishReason?: string;
  modelVersion?: string;
}

export interface CloudChatStreamParams {
  systemInstruction: string;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  maxOutputTokens: number;
  temperature: number;
  signal: AbortSignal;
}

export type CloudStreamGeneratorFn = (
  params: CloudChatStreamParams
) => AsyncGenerator<CloudStreamChunk, void, unknown>;

export interface CloudMultimodalParams {
  mimeType: string;
  base64Data: string;
  fileName: string;
  prompt: string;
  signal: AbortSignal;
}

export type CloudMultimodalGenerateFn = (
  params: CloudMultimodalParams
) => Promise<{ text: string; modelVersion: string }>;

export interface ResolvedAiProviderConfig {
  configuredProvider: AiProviderKind;
  activeProvider: Exclude<AiProviderKind, 'auto'>;
  cloudAvailable: boolean;
  primaryModel: string;
  fallbackModel: string;
  publicModelLabel: string;
  // Provider-specific fields
  geminiApiKey: string;
  geminiBaseUrl: string;
  gcpProjectId: string;
  vertexLocation: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiVisionModel: string;
}

function readEnv(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  return typeof v === 'string' ? v.trim() : '';
}

export function formatPublicCloudModelLabel(
  provider: Exclude<AiProviderKind, 'auto'>,
  modelId: string
): string {
  const clean = (modelId || '').trim();
  if (provider === 'offline-only') return 'On-Device Gemma 3 1B-IT';
  if (provider === 'gemini') return clean ? `Gemini API · ${clean}` : 'Gemini API';
  if (provider === 'vertex') return clean ? `Vertex AI · ${clean}` : 'Vertex AI';
  return clean ? `Cloud AI · ${clean}` : 'OpenAI-Compatible Cloud AI';
}

export function resolveAiProviderConfig(
  env: NodeJS.ProcessEnv = process.env
): ResolvedAiProviderConfig {
  const rawProvider = readEnv(env, 'AI_PROVIDER').toLowerCase();
  const configuredProvider: AiProviderKind =
    rawProvider === 'offline-only' ||
    rawProvider === 'gemini' ||
    rawProvider === 'vertex' ||
    rawProvider === 'openai-compatible'
      ? rawProvider
      : 'auto';

  const geminiApiKey = readEnv(env, 'GEMINI_API_KEY');
  const geminiBaseUrl = (
    readEnv(env, 'GEMINI_API_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '');
  const gcpProjectId = readEnv(env, 'GCP_PROJECT_ID') || readEnv(env, 'GOOGLE_CLOUD_PROJECT');
  const vertexLocation = readEnv(env, 'VERTEX_LOCATION') || 'global';
  const openaiBaseUrl = readEnv(env, 'OPENAI_COMPAT_BASE_URL').replace(/\/+$/, '');
  const openaiApiKey = readEnv(env, 'OPENAI_COMPAT_API_KEY');

  let activeProvider: Exclude<AiProviderKind, 'auto'> = 'offline-only';
  if (configuredProvider !== 'auto') {
    activeProvider = configuredProvider;
  } else if (openaiBaseUrl) {
    activeProvider = 'openai-compatible';
  } else if (geminiApiKey) {
    activeProvider = 'gemini';
  } else if (gcpProjectId) {
    activeProvider = 'vertex';
  } else {
    activeProvider = 'offline-only';
  }

  let primaryModel = '';
  let fallbackModel = '';
  let cloudAvailable = false;

  if (activeProvider === 'gemini') {
    primaryModel = readEnv(env, 'GEMINI_MODEL') || 'gemini-2.5-flash-lite';
    fallbackModel = readEnv(env, 'GEMINI_FALLBACK_MODEL') || 'gemini-2.0-flash-lite';
    cloudAvailable = Boolean(geminiApiKey);
  } else if (activeProvider === 'vertex') {
    primaryModel = readEnv(env, 'VERTEX_MODEL') || 'gemini-2.5-flash-lite';
    fallbackModel = readEnv(env, 'VERTEX_FALLBACK_MODEL') || 'gemini-2.0-flash-lite';
    cloudAvailable = Boolean(gcpProjectId);
  } else if (activeProvider === 'openai-compatible') {
    primaryModel = readEnv(env, 'OPENAI_COMPAT_MODEL') || 'gpt-4o-mini';
    fallbackModel = readEnv(env, 'OPENAI_COMPAT_FALLBACK_MODEL') || '';
    cloudAvailable = Boolean(openaiBaseUrl);
  } else {
    primaryModel = 'gemma-3-1b-it';
    cloudAvailable = false;
  }

  const openaiVisionModel = readEnv(env, 'OPENAI_COMPAT_VISION_MODEL') || primaryModel;

  return {
    configuredProvider,
    activeProvider,
    cloudAvailable,
    primaryModel,
    fallbackModel,
    publicModelLabel: formatPublicCloudModelLabel(activeProvider, primaryModel),
    geminiApiKey,
    geminiBaseUrl,
    gcpProjectId,
    vertexLocation,
    openaiBaseUrl,
    openaiApiKey,
    openaiVisionModel,
  };
}

export function getPublicAiProviderStatus(config: ResolvedAiProviderConfig): AiProviderStatus {
  return {
    configuredProvider: config.configuredProvider,
    activeProvider: config.activeProvider,
    cloudAvailable: config.cloudAvailable,
    modelLabel: config.publicModelLabel,
  };
}

function parseGeminiSseLine(line: string, chosenModel: string): CloudStreamChunk | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const jsonStr = trimmed.slice(5).trim();
  if (!jsonStr || jsonStr === '[DONE]') return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonStr) as Record<string, unknown>;
  } catch {
    return null;
  }

  const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const cand0 = (candidates[0] || {}) as Record<string, unknown>;
  const content = (cand0.content || {}) as Record<string, unknown>;
  const parts = Array.isArray(content.parts) ? content.parts : [];
  let delta = '';
  for (const p of parts) {
    if (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string') {
      delta += (p as { text: string }).text;
    }
  }
  const usage = (parsed.usageMetadata || {}) as Record<string, unknown>;
  const candidatesTokenCount =
    typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined;
  const finishReason = typeof cand0.finishReason === 'string' ? cand0.finishReason : undefined;
  const modelVersion =
    typeof parsed.modelVersion === 'string' ? parsed.modelVersion : chosenModel;

  if (delta || candidatesTokenCount !== undefined || finishReason) {
    return {
      textDelta: delta,
      candidatesTokenCount,
      finishReason,
      modelVersion,
    };
  }
  return null;
}

function parseOpenAiSseLine(line: string, chosenModel: string): CloudStreamChunk | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const jsonStr = trimmed.slice(5).trim();
  if (!jsonStr || jsonStr === '[DONE]') return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonStr) as Record<string, unknown>;
  } catch {
    return null;
  }

  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const choice0 = (choices[0] || {}) as Record<string, unknown>;
  const deltaObj = (choice0.delta || {}) as Record<string, unknown>;
  const delta = typeof deltaObj.content === 'string' ? deltaObj.content : '';
  const finishReason =
    typeof choice0.finish_reason === 'string' ? choice0.finish_reason : undefined;
  const usage = (parsed.usage || {}) as Record<string, unknown>;
  const candidatesTokenCount =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined;
  const modelVersion = typeof parsed.model === 'string' ? parsed.model : chosenModel;

  if (delta || candidatesTokenCount !== undefined || finishReason) {
    return {
      textDelta: delta,
      candidatesTokenCount,
      finishReason,
      modelVersion,
    };
  }
  return null;
}

const MAX_SSE_BUFFER_CHARS = 256 * 1024;

async function* iterateSseStream(
  body: ReadableStream<Uint8Array>,
  parseLine: (line: string) => CloudStreamChunk | null
): AsyncGenerator<CloudStreamChunk, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_SSE_BUFFER_CHARS) {
        throw new Error('Upstream AI SSE line exceeds safety buffer limit');
      }
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const chunk = parseLine(line);
        if (chunk) yield chunk;
      }
    }

    if (buffer.trim()) {
      const tail = parseLine(buffer);
      if (tail) yield tail;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

interface CachedAccessToken {
  token: string;
  expiresAtMs: number;
}

export function createVertexAccessTokenResolver(
  env: NodeJS.ProcessEnv
): () => Promise<string> {
  let cachedToken: CachedAccessToken | null = null;

  return async function resolveVertexAccessToken(): Promise<string> {
    const staticToken = readEnv(env, 'VERTEX_ACCESS_TOKEN');
    if (staticToken) return staticToken;

    const now = Date.now();
    if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
      return cachedToken.token;
    }

    // 1. GCE / Cloud Run Metadata Server (Workload Identity ADC — zero static keys)
    try {
      const metaRes = await fetch(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
        {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: AbortSignal.timeout(1800),
        }
      );
      if (metaRes.ok) {
        const data = (await metaRes.json()) as {
          access_token?: string;
          expires_in?: number;
        };
        if (data.access_token) {
          cachedToken = {
            token: data.access_token,
            expiresAtMs: now + Math.max(120, Number(data.expires_in || 3000)) * 1000,
          };
          return cachedToken.token;
        }
      }
    } catch {
      // Not on GCE/Cloud Run metadata fabric
    }

    // 2. Opt-in local developer gcloud ADC (explicitly opted in via VERTEX_USE_LOCAL_GCLOUD=true)
    if (env.NODE_ENV !== 'production' && env.VERTEX_USE_LOCAL_GCLOUD === 'true') {
      const { stdout } = await execFileAsync('gcloud', ['auth', 'print-access-token'], {
        timeout: 4500,
      });
      const tok = stdout.trim();
      if (tok) {
        cachedToken = {
          token: tok,
          expiresAtMs: now + 10 * 60_000,
        };
        return tok;
      }
    }

    throw new Error('Vertex AI ADC access token unavailable');
  };
}

function buildVertexBaseHost(location: string): string {
  return location === 'global'
    ? 'https://aiplatform.googleapis.com'
    : `https://${location}-aiplatform.googleapis.com`;
}

export function createCloudStreamGenerator(
  config: ResolvedAiProviderConfig,
  env: NodeJS.ProcessEnv = process.env
): CloudStreamGeneratorFn {
  if (config.activeProvider === 'offline-only' || !config.cloudAvailable) {
    return async function* () {
      throw new Error('Cloud AI provider is disabled (offline-only mode)');
    };
  }

  if (config.activeProvider === 'gemini') {
    return async function* (params) {
      const models =
        config.fallbackModel && config.fallbackModel !== config.primaryModel
          ? [config.primaryModel, config.fallbackModel]
          : [config.primaryModel];

      let response: Response | null = null;
      let chosenModel = config.primaryModel;
      let lastErrorText = '';

      for (const candidateModel of models) {
        chosenModel = candidateModel;
        const url = `${config.geminiBaseUrl}/models/${encodeURIComponent(candidateModel)}:streamGenerateContent?alt=sse`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': config.geminiApiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.systemInstruction }] },
            contents: params.contents,
            generationConfig: {
              maxOutputTokens: params.maxOutputTokens,
              temperature: params.temperature,
            },
          }),
          redirect: 'error',
          signal: params.signal,
        });

        if (res.ok && res.body) {
          response = res;
          break;
        }
        lastErrorText = (await res.text().catch(() => '')).slice(0, 220);
        if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
          throw new Error(`Gemini API HTTP ${res.status}: ${lastErrorText}`);
        }
      }

      if (!response || !response.body) {
        throw new Error(`Gemini API unavailable: ${lastErrorText}`);
      }

      yield* iterateSseStream(response.body, (line) => parseGeminiSseLine(line, chosenModel));
    };
  }

  if (config.activeProvider === 'vertex') {
    const resolveToken = createVertexAccessTokenResolver(env);
    return async function* (params) {
      const token = await resolveToken();
      const models =
        config.fallbackModel && config.fallbackModel !== config.primaryModel
          ? [config.primaryModel, config.fallbackModel]
          : [config.primaryModel];

      let response: Response | null = null;
      let chosenModel = config.primaryModel;
      let lastErrorText = '';

      for (const candidateModel of models) {
        chosenModel = candidateModel;
        const host = buildVertexBaseHost(config.vertexLocation);
        const url = `${host}/v1/projects/${encodeURIComponent(config.gcpProjectId)}/locations/${encodeURIComponent(config.vertexLocation)}/publishers/google/models/${encodeURIComponent(candidateModel)}:streamGenerateContent?alt=sse`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.systemInstruction }] },
            contents: params.contents,
            generationConfig: {
              maxOutputTokens: params.maxOutputTokens,
              temperature: params.temperature,
            },
          }),
          redirect: 'error',
          signal: params.signal,
        });

        if (res.ok && res.body) {
          response = res;
          break;
        }
        lastErrorText = (await res.text().catch(() => '')).slice(0, 220);
        if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
          throw new Error(`Vertex AI HTTP ${res.status}: ${lastErrorText}`);
        }
      }

      if (!response || !response.body) {
        throw new Error(`Vertex AI unavailable: ${lastErrorText}`);
      }

      yield* iterateSseStream(response.body, (line) => parseGeminiSseLine(line, chosenModel));
    };
  }

  // activeProvider === 'openai-compatible'
  return async function* (params) {
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: params.systemInstruction },
      ...params.contents.map((turn) => ({
        role: (turn.role === 'model' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: turn.parts.map((p) => p.text).join('\n'),
      })),
    ];

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (config.openaiApiKey) {
      headers.Authorization = `Bearer ${config.openaiApiKey}`;
    }

    const endpoint = config.openaiBaseUrl.endsWith('/chat/completions')
      ? config.openaiBaseUrl
      : `${config.openaiBaseUrl}/chat/completions`;

    const models =
      config.fallbackModel && config.fallbackModel !== config.primaryModel
        ? [config.primaryModel, config.fallbackModel]
        : [config.primaryModel];

    let response: Response | null = null;
    let chosenModel = config.primaryModel;
    let lastErrorText = '';

    for (const candidateModel of models) {
      chosenModel = candidateModel;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: candidateModel,
          messages,
          max_tokens: params.maxOutputTokens,
          temperature: params.temperature,
          stream: true,
        }),
        redirect: 'error',
        signal: params.signal,
      });

      if (res.ok && res.body) {
        response = res;
        break;
      }
      lastErrorText = (await res.text().catch(() => '')).slice(0, 220);
      if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
        throw new Error(`OpenAI-compatible AI HTTP ${res.status}: ${lastErrorText}`);
      }
    }

    if (!response || !response.body) {
      throw new Error(`OpenAI-compatible AI unavailable: ${lastErrorText}`);
    }

    yield* iterateSseStream(response.body, (line) => parseOpenAiSseLine(line, chosenModel));
  };
}

export function createCloudMultimodalGenerator(
  config: ResolvedAiProviderConfig,
  env: NodeJS.ProcessEnv = process.env
): CloudMultimodalGenerateFn {
  if (config.activeProvider === 'offline-only' || !config.cloudAvailable) {
    return async () => {
      throw new Error('Cloud AI OCR unavailable (offline-only mode)');
    };
  }

  if (config.activeProvider === 'gemini') {
    return async (params) => {
      const models =
        config.fallbackModel && config.fallbackModel !== config.primaryModel
          ? [config.primaryModel, config.fallbackModel]
          : [config.primaryModel];
      let lastErrorText = '';

      for (const candidateModel of models) {
        const url = `${config.geminiBaseUrl}/models/${encodeURIComponent(candidateModel)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': config.geminiApiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { inlineData: { mimeType: params.mimeType, data: params.base64Data } },
                  { text: params.prompt },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 4096,
              responseMimeType: 'application/json',
            },
          }),
          redirect: 'error',
          signal: params.signal,
        });

        if (res.ok) {
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            modelVersion?: string;
          };
          const text = (json.candidates?.[0]?.content?.parts ?? [])
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join('')
            .trim();
          if (!text) throw new Error('Gemini API returned empty multimodal response');
          return { text, modelVersion: json.modelVersion || candidateModel };
        }
        lastErrorText = (await res.text().catch(() => '')).slice(0, 220);
        if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
          throw new Error(`Gemini Multimodal HTTP ${res.status}: ${lastErrorText}`);
        }
      }
      throw new Error(`Gemini Multimodal unavailable: ${lastErrorText}`);
    };
  }

  if (config.activeProvider === 'vertex') {
    const resolveToken = createVertexAccessTokenResolver(env);
    return async (params) => {
      const token = await resolveToken();
      const models =
        config.fallbackModel && config.fallbackModel !== config.primaryModel
          ? [config.primaryModel, config.fallbackModel]
          : [config.primaryModel];
      let lastErrorText = '';

      for (const candidateModel of models) {
        const host = buildVertexBaseHost(config.vertexLocation);
        const url = `${host}/v1/projects/${encodeURIComponent(config.gcpProjectId)}/locations/${encodeURIComponent(config.vertexLocation)}/publishers/google/models/${encodeURIComponent(candidateModel)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { inlineData: { mimeType: params.mimeType, data: params.base64Data } },
                  { text: params.prompt },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 4096,
              responseMimeType: 'application/json',
            },
          }),
          redirect: 'error',
          signal: params.signal,
        });

        if (res.ok) {
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            modelVersion?: string;
          };
          const text = (json.candidates?.[0]?.content?.parts ?? [])
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join('')
            .trim();
          if (!text) throw new Error('Vertex AI returned empty multimodal response');
          return { text, modelVersion: json.modelVersion || candidateModel };
        }
        lastErrorText = (await res.text().catch(() => '')).slice(0, 220);
        if (res.status !== 404 && res.status !== 503 && res.status !== 429) {
          throw new Error(`Vertex AI Multimodal HTTP ${res.status}: ${lastErrorText}`);
        }
      }
      throw new Error(`Vertex AI Multimodal unavailable: ${lastErrorText}`);
    };
  }

  // activeProvider === 'openai-compatible' (supports image vision OCR; PDFs gracefully fall back to local extractor)
  return async (params) => {
    if (!params.mimeType.startsWith('image/')) {
      throw new Error('OpenAI-compatible multimodal OCR supports images; falling back to local PDF text extractor');
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.openaiApiKey) headers.Authorization = `Bearer ${config.openaiApiKey}`;
    const endpoint = config.openaiBaseUrl.endsWith('/chat/completions')
      ? config.openaiBaseUrl
      : `${config.openaiBaseUrl}/chat/completions`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.openaiVisionModel,
        temperature: 0.1,
        max_tokens: 4096,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: params.prompt },
              {
                type: 'image_url',
                image_url: { url: `data:${params.mimeType};base64,${params.base64Data}` },
              },
            ],
          },
        ],
      }),
      redirect: 'error',
      signal: params.signal,
    });
    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 220);
      throw new Error(`OpenAI-compatible Vision HTTP ${res.status}: ${errText}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      model?: string;
    };
    const text = (json.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new Error('OpenAI-compatible Vision returned empty response');
    return { text, modelVersion: json.model || config.openaiVisionModel };
  };
}
