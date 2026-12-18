import type { ChatStorage, Message, Thread, UserMessage } from "@openuidev/react-ui";

const STORAGE_KEY = "incident-screen-copilot-threads-v1";

type StoredThread = { thread: Thread; messages: Message[] };

function load(): StoredThread[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredThread[]) : [];
  } catch {
    return [];
  }
}

function save(threads: StoredThread[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
  } catch {
    // Storage full or unavailable: the in-session chat still works.
  }
}

function titleOf(message: UserMessage): string {
  const content = (message as { content?: unknown }).content;
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  return text.replace(/\s+/g, " ").slice(0, 48) || "Incident";
}

/** Browser-local thread storage for demo mode (no Thesys key configured). */
export const localChatStorage: ChatStorage = {
  thread: {
    async listThreads() {
      return { threads: load().map((entry) => entry.thread) };
    },
    async createThread(firstMessage: UserMessage) {
      const thread: Thread = {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: titleOf(firstMessage),
        createdAt: new Date().toISOString(),
      };
      const threads = load();
      threads.unshift({ thread, messages: [firstMessage as unknown as Message] });
      save(threads);
      return thread;
    },
    async getMessages(threadId: string) {
      return load().find((entry) => entry.thread.id === threadId)?.messages ?? [];
    },
    async updateThread(thread: Thread) {
      const threads = load().map((entry) => (entry.thread.id === thread.id ? { ...entry, thread } : entry));
      save(threads);
      return thread;
    },
    async deleteThread(id: string) {
      save(load().filter((entry) => entry.thread.id !== id));
    },
  },
};
