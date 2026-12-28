import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { UserId } from "@/lib/ids";
import { getRedis } from "@/lib/redis";

const receiptIds = z.array(z.number().int().positive());
const receiptKey = (userId: UserId | number, sessionId: string, token: string) =>
  `ai_inbox_list:${userId}:${sessionId}:${token}`;

export async function recordInboxList(
  userId: UserId | number,
  sessionId: string,
  notificationIds: number[]
) {
  const token = randomUUID();
  const redis = await getRedis();
  await redis.set(receiptKey(userId, sessionId, token), JSON.stringify(notificationIds), "EX", 900);
  return token;
}

export async function inboxListCoversBatch(
  userId: UserId | number,
  sessionId: string,
  tokens: string[],
  notificationIds: number[]
) {
  const redis = await getRedis();
  const uniqueTokens = [...new Set(tokens)];
  const storedValues = await Promise.all(
    uniqueTokens.map((token) => redis.get(receiptKey(userId, sessionId, token)))
  );
  const listed = new Set<number>();
  for (const stored of storedValues) {
    if (!stored) return false;
    const ids = receiptIds.parse(JSON.parse(stored));
    for (const id of ids) listed.add(id);
  }
  return notificationIds.every((id) => listed.has(id));
}

export async function recordInboxCursor(userId: UserId | number, sessionId: string, ids: number[]) {
  const token = randomUUID();
  const redis = await getRedis();
  await redis.set(`ai_inbox_cursor:${userId}:${sessionId}:${token}`, JSON.stringify(ids), "EX", 900);
  return token;
}

export async function readInboxCursor(userId: UserId | number, sessionId: string, token: string) {
  const redis = await getRedis();
  const stored = await redis.get(`ai_inbox_cursor:${userId}:${sessionId}:${token}`);
  return stored ? z.array(z.number().int()).parse(JSON.parse(stored)) : null;
}

const pendingArchiveSchema = z.object({
  notification_ids: receiptIds.min(1),
  list_tokens: z.array(z.string().uuid()).min(1),
});
const pendingArchiveKey = (userId: UserId | number, sessionId: string) => `ai_inbox_pending:${userId}:${sessionId}`;

export async function recordPendingInboxArchive(userId: UserId | number, sessionId: string, batch: z.infer<typeof pendingArchiveSchema>) {
  const redis = await getRedis();
  await redis.set(pendingArchiveKey(userId, sessionId), JSON.stringify(batch), "EX", 900);
}

export async function readPendingInboxArchive(userId: UserId | number, sessionId: string) {
  const redis = await getRedis();
  const stored = await redis.get(pendingArchiveKey(userId, sessionId));
  return stored ? pendingArchiveSchema.parse(JSON.parse(stored)) : null;
}

const continuationSchema = z.object({ token: z.string().uuid(), offset: z.number().int().min(0) });
const continuationKey = (userId: UserId | number, sessionId: string) => `ai_inbox_next:${userId}:${sessionId}`;

export async function recordInboxContinuation(userId: UserId | number, sessionId: string, cursor: z.infer<typeof continuationSchema> | null) {
  const redis = await getRedis();
  await redis.set(continuationKey(userId, sessionId), JSON.stringify(cursor), "EX", 900);
}

export async function readInboxContinuation(userId: UserId | number, sessionId: string) {
  const redis = await getRedis();
  const stored = await redis.get(continuationKey(userId, sessionId));
  return stored === null ? undefined : continuationSchema.nullable().parse(JSON.parse(stored));
}
