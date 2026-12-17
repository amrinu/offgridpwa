import type { AssistantSettings, ChatMessage, LanguageMode } from '../types';
import { GLOBAL_LANGUAGE_OPTIONS } from '../worker/retrievalEngine';

const CHAT_STORAGE_KEY = 'offgridpwa_chat_v1';
const SIMULATED_OFFGRID_KEY = 'offgridpwa_sim_offgrid_v1';
const SETTINGS_STORAGE_KEY = 'offgridpwa_settings_v1';

const VALID_LANG_MODES = new Set<LanguageMode>(GLOBAL_LANGUAGE_OPTIONS.map((o) => o.mode));

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  routingMode: 'hybrid-auto',
  groundingMode: 'factual-rag',
  languageMode: 'auto',
  temperature: 0.1,
  responseLength: 'concise',
  showCitations: true,
  customContextNote: '',
};

export function loadPersistedChat(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed.slice(-30) as ChatMessage[]).map((m) => ({
      ...m,
      isStreaming: false,
    }));
  } catch {
    return [];
  }
}

export function savePersistedChat(messages: ChatMessage[]): void {
  try {
    const completed = messages.filter((m) => !m.isStreaming || m.content.trim().length > 0);
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(completed.slice(-30)));
  } catch {
    // Ignore storage full errors
  }
}

export function clearPersistedChat(): void {
  try {
    localStorage.removeItem(CHAT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function loadSimulatedOffGrid(): boolean {
  try {
    return localStorage.getItem(SIMULATED_OFFGRID_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSimulatedOffGrid(active: boolean): void {
  try {
    localStorage.setItem(SIMULATED_OFFGRID_KEY, active ? '1' : '0');
  } catch {
    // Ignore
  }
}

export function loadAssistantSettings(): AssistantSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ASSISTANT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AssistantSettings>;
    return {
      routingMode: parsed.routingMode === 'local-only' ? 'local-only' : 'hybrid-auto',
      groundingMode:
        parsed.groundingMode === 'strict-sop' || parsed.groundingMode === 'conversational'
          ? parsed.groundingMode
          : 'factual-rag',
      languageMode:
        typeof parsed.languageMode === 'string' &&
        VALID_LANG_MODES.has(parsed.languageMode as LanguageMode)
          ? (parsed.languageMode as LanguageMode)
          : 'auto',
      temperature:
        typeof parsed.temperature === 'number' &&
        parsed.temperature >= 0 &&
        parsed.temperature <= 1
          ? parsed.temperature
          : DEFAULT_ASSISTANT_SETTINGS.temperature,
      responseLength:
        parsed.responseLength === 'concise' ||
        parsed.responseLength === 'standard' ||
        parsed.responseLength === 'detailed'
          ? parsed.responseLength
          : DEFAULT_ASSISTANT_SETTINGS.responseLength,
      showCitations:
        typeof parsed.showCitations === 'boolean'
          ? parsed.showCitations
          : DEFAULT_ASSISTANT_SETTINGS.showCitations,
      customContextNote:
        typeof parsed.customContextNote === 'string'
          ? parsed.customContextNote.slice(0, 280)
          : '',
    };
  } catch {
    return { ...DEFAULT_ASSISTANT_SETTINGS };
  }
}

export function saveAssistantSettings(settings: AssistantSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore
  }
}
