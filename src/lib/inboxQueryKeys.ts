import type { UserId } from "@/lib/ids";

export const INBOX_QUERY_KEY = ["inbox"] as const;
export const inboxDataQueryKey = (userId: UserId | number | null | undefined) =>
  [...INBOX_QUERY_KEY, "data", userId] as const;
export const inboxAccessQueryKey = (userId: UserId | number | null | undefined) =>
  [...INBOX_QUERY_KEY, "access", userId] as const;
