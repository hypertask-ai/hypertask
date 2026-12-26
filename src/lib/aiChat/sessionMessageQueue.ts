import type { FileItem } from "@/components/Common/AttachmentsUpload/FileUploadHandler";
import type { AiChatProcessedAttachment } from "@/hooks/MultiPages/AIChat/aiChatShared";
import type { UserId } from "@/lib/ids";

export type QueuedAiChatMessage = {
  id: string;
  assistantMessageId?: string;
  content: string;
  html: string;
  files: FileItem[];
  attachments?: AiChatProcessedAttachment[];
};

export function createSessionMessageQueue(userId: UserId | number, storage: Storage | null, onChange: () => void) {
  const queues = new Map<string, QueuedAiChatMessage[]>();
  const preparing = new Map<string, QueuedAiChatMessage[]>();
  const key = (sessionId: string) => `ht:aiChatQueue:${userId}:${sessionId}`;
  const pendingBySession: Record<string, Promise<void> | undefined> = Object.create(null);
  const queue = {
    sessionId: undefined as string | undefined,
    get(sessionId: string): QueuedAiChatMessage[] {
      if (!queues.has(sessionId)) {
        try {
          const saved: unknown = JSON.parse(storage?.getItem(key(sessionId)) ?? "[]");
          queues.set(sessionId, Array.isArray(saved) ? saved.map((item) => ({ ...item, files: [] })) : []);
        } catch {
          queues.set(sessionId, []);
        }
      }
      return queues.get(sessionId)!;
    },
    set(sessionId: string, messages: QueuedAiChatMessage[], beforeNotify?: () => void): void {
      if (!storage) throw new Error("Session storage is unavailable");
      if (messages.length) storage.setItem(key(sessionId), JSON.stringify(messages.map(({ id, assistantMessageId, content, html, attachments }) => ({ id, assistantMessageId, content, html, attachments }))));
      else storage.removeItem(key(sessionId));
      queues.set(sessionId, messages);
      beforeNotify?.();
      onChange();
    },
    hasPending(sessionId: string): boolean {
      return (preparing.get(sessionId)?.length ?? 0) > 0;
    },
    enqueue(sessionId: string, message: QueuedAiChatMessage, prepare: () => Promise<AiChatProcessedAttachment[]>, onStored?: () => void): Promise<boolean> {
      const submissions = preparing.get(sessionId) ?? [];
      if (submissions.some((item) => item.content === message.content && item.html === message.html &&
          item.files.length === message.files.length && item.files.every((file, index) => file === message.files[index]))) {
        return Promise.resolve(false);
      }
      preparing.set(sessionId, [...submissions, message]);
      const previous = pendingBySession[sessionId] ?? Promise.resolve();
      const addition = previous.then(async () => {
        try {
          const attachments = await prepare();
          queue.set(sessionId, [...queue.get(sessionId), { ...message, attachments }], onStored);
          return true;
        } finally {
          preparing.set(sessionId, (preparing.get(sessionId) ?? []).filter((item) => item !== message));
        }
      });
      const tail = addition.then(() => {}, () => {});
      pendingBySession[sessionId] = tail;
      void tail.then(() => {
        if (pendingBySession[sessionId] === tail) pendingBySession[sessionId] = undefined;
      });
      return addition;
    },
  };
  return queue;
}

export type SessionMessageQueue = ReturnType<typeof createSessionMessageQueue>;
