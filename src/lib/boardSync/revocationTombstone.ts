import type { ProjectId, UserId } from "@/lib/ids";

const quarantined = new Set<string>();

const tombstoneKey = (accountId: UserId, projectId: ProjectId) =>
  `${accountId}:${projectId}`;

const fallbackStorageKey = (accountId: UserId, projectId: ProjectId) =>
  `hypertask:board-revoked:${accountId}:${projectId}`;

const readFallbackFlag = (accountId: UserId, projectId: ProjectId): boolean => {
  try {
    return (
      globalThis.localStorage?.getItem(
        fallbackStorageKey(accountId, projectId),
      ) === "1"
    );
  } catch {
    return false;
  }
};

export const recordBoardRevocationTombstone = (
  accountId: UserId,
  projectId: ProjectId,
): void => {
  quarantined.add(tombstoneKey(accountId, projectId));
};

export const persistBoardRevocationFallback = (
  accountId: UserId,
  projectId: ProjectId,
): void => {
  try {
    globalThis.localStorage?.setItem(
      fallbackStorageKey(accountId, projectId),
      "1",
    );
  } catch (error) {
    console.warn("[revocationTombstone] Could not persist the fallback flag", error instanceof Error ? error.message : "unknown");
  }
};

export const clearBoardRevocationTombstone = (
  accountId: UserId,
  projectId: ProjectId,
): void => {
  quarantined.delete(tombstoneKey(accountId, projectId));
  try {
    globalThis.localStorage?.removeItem(
      fallbackStorageKey(accountId, projectId),
    );
  } catch (error) {
    console.warn("[revocationTombstone] Could not clear the fallback flag", error instanceof Error ? error.message : "unknown");
  }
};

export const isBoardRevocationTombstoned = (
  accountId: UserId,
  projectId: ProjectId,
): boolean =>
  quarantined.has(tombstoneKey(accountId, projectId)) ||
  readFallbackFlag(accountId, projectId);
