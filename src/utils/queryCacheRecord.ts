import type { PersistedClient } from "@tanstack/react-query-persist-client";

import { MAX_PERSISTED_CLIENT_BYTES } from "@/utils/queryPersistence";

export const QUERY_CACHE_RECORD_SCHEMA_VERSION = 1 as const;

export type QueryCacheRecordV1 = {
  key: string;
  schemaVersion: typeof QUERY_CACHE_RECORD_SCHEMA_VERSION;
  accountId: number;
  revision: string;
  updatedAt: number;
  bytes: number;
  payload: Blob;
};

export const accountCacheKey = (accountId: number) => `account:${accountId}`;
export const validAccountId = (accountId: number | null): accountId is number =>
  Number.isSafeInteger(accountId) && Number(accountId) > 0;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && !Array.isArray(value) && typeof value === "object";

export const isPersistedClient = (value: unknown): value is PersistedClient => {
  if (!isObject(value) || !isObject(value.clientState)) return false;
  const queries = value.clientState.queries;
  const mutations = value.clientState.mutations;
  return (
    Number.isFinite(value.timestamp) &&
    Number(value.timestamp) > 0 &&
    typeof value.buster === "string" &&
    Array.isArray(queries) &&
    queries.every(
      (query) =>
        isObject(query) &&
        Array.isArray(query.queryKey) &&
        typeof query.queryHash === "string" &&
        isObject(query.state),
    ) &&
    Array.isArray(mutations) &&
    mutations.every(
      (mutation) => isObject(mutation) && isObject(mutation.state),
    )
  );
};

export const recordRevision = (value: unknown): string | undefined =>
  isObject(value) && typeof value.revision === "string"
    ? value.revision
    : undefined;

const isOrderableQueryCacheRecord = (
  value: unknown,
): value is QueryCacheRecordV1 =>
  isObject(value) &&
  typeof value.key === "string" &&
  typeof value.accountId === "number" &&
  value.key === accountCacheKey(value.accountId) &&
  value.schemaVersion === QUERY_CACHE_RECORD_SCHEMA_VERSION &&
  validAccountId(value.accountId) &&
  typeof value.revision === "string" &&
  Number.isSafeInteger(value.updatedAt) &&
  Number(value.updatedAt) > 0 &&
  Number.isSafeInteger(value.bytes) &&
  Number(value.bytes) >= 0 &&
  Number(value.bytes) <= MAX_PERSISTED_CLIENT_BYTES &&
  value.payload instanceof Blob &&
  value.payload.size === value.bytes &&
  value.payload.type === "application/json";

export const shouldReplaceQueryCacheRecord = (
  existing: unknown,
  incoming: QueryCacheRecordV1,
) => {
  if (!isOrderableQueryCacheRecord(existing)) return true;
  if (incoming.updatedAt !== existing.updatedAt) {
    return incoming.updatedAt > existing.updatedAt;
  }
  return incoming.revision > existing.revision;
};
