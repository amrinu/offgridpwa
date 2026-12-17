import { isValidCategoryFilter } from '../data/knowledgePack';
import type { ChatMessage, ChatThread, TopicCategoryId } from '../types';

const THREADS_STORAGE_KEY = 'offgridpwa_threads_v1';
const ACTIVE_THREAD_KEY = 'offgridpwa_active_thread_v1';
const LEGACY_CHAT_KEY = 'offgridpwa_chat_v1';
const MAX_THREADS = 40;
const MAX_MESSAGES_PER_THREAD = 50;

export function createEmptyThread(categoryFilter: TopicCategoryId = 'all'): ChatThread {
  const now = Date.now();
  return {
    id: `thr-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New inquiry',
    createdAt: now,
    updatedAt: now,
    categoryFilter,
    messages: [],
  };
}

export function deriveThreadTitle(messages: ChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  if (!firstUser) return 'New inquiry';
  const compact = firstUser.content.replace(/\s+/g, ' ').trim();
  if (compact.length <= 48) return compact;
  return `${compact.slice(0, 45).trimEnd()}…`;
}

export function loadThreadsState(): { threads: ChatThread[]; activeThreadId: string } {
  try {
    const raw = localStorage.getItem(THREADS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized: ChatThread[] = parsed
          .slice(0, MAX_THREADS)
          .filter((t) => t && typeof t.id === 'string' && Array.isArray(t.messages))
          .map((t) => ({
            id: String(t.id),
            title:
              typeof t.title === 'string' && t.title.trim()
                ? t.title
                : deriveThreadTitle(t.messages),
            createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now(),
            updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : Date.now(),
            categoryFilter: isValidCategoryFilter(t.categoryFilter) ? t.categoryFilter : 'all',
            messages: (t.messages as ChatMessage[]).slice(-MAX_MESSAGES_PER_THREAD).map((m) => ({
              ...m,
              isStreaming: false,
            })),
          }));

        if (sanitized.length > 0) {
          const savedActive = localStorage.getItem(ACTIVE_THREAD_KEY);
          const activeThreadId =
            savedActive && sanitized.some((t) => t.id === savedActive)
              ? savedActive
              : sanitized[0].id;
          return { threads: sanitized, activeThreadId };
        }
      }
    }

    const legacyRaw = localStorage.getItem(LEGACY_CHAT_KEY);
    if (legacyRaw) {
      const legacyMsgs = JSON.parse(legacyRaw);
      if (Array.isArray(legacyMsgs) && legacyMsgs.length > 0) {
        const migrated = createEmptyThread('all');
        migrated.messages = (legacyMsgs as ChatMessage[])
          .slice(-MAX_MESSAGES_PER_THREAD)
          .map((m) => ({
            ...m,
            isStreaming: false,
          }));
        migrated.title = deriveThreadTitle(migrated.messages);
        migrated.createdAt = migrated.messages[0]?.createdAt ?? Date.now();
        migrated.updatedAt =
          migrated.messages[migrated.messages.length - 1]?.createdAt ?? Date.now();
        saveThreadsState([migrated], migrated.id);
        return { threads: [migrated], activeThreadId: migrated.id };
      }
    }
  } catch {
    // Fallback to clean empty thread
  }

  const initial = createEmptyThread('all');
  return { threads: [initial], activeThreadId: initial.id };
}

export function saveThreadsState(threads: ChatThread[], activeThreadId: string): void {
  try {
    const normalized = threads.slice(0, MAX_THREADS).map((t) => ({
      ...t,
      messages: t.messages
        .filter((m) => !m.isStreaming || m.content.trim().length > 0)
        .slice(-MAX_MESSAGES_PER_THREAD),
    }));
    localStorage.setItem(THREADS_STORAGE_KEY, JSON.stringify(normalized));
    localStorage.setItem(ACTIVE_THREAD_KEY, activeThreadId);
  } catch {
    // Ignore storage quota errors
  }
}

export function filterThreadsByQuery(threads: ChatThread[], query: string): ChatThread[] {
  const q = query.trim().toLowerCase();
  if (!q) return threads;
  return threads.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      t.messages.some((m) => m.content.toLowerCase().includes(q))
  );
}
