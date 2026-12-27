import type { ProjectId, UserId } from "@/lib/ids";

const quarantined = new Set<string>();

const tombstoneKey = (accountId: UserId | number, projectId: ProjectId | number) =>
  `${accountId}:${projectId}`;

const fallbackStorageKey = (accountId: UserId | number, projectId: ProjectId | number) =>
  `hypertask:board-revoked:${accountId}:${projectId}`;

const readFallbackFlag = (accountId: UserId | number, projectId: ProjectId | number): boolean => {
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
  accountId: UserId | number,
  projectId: ProjectId | number,
): void => {
  quarantined.add(tombstoneKey(accountId, projectId));
};

export const persistBoardRevocationFallback = (
  accountId: UserId | number,
  projectId: ProjectId | number,
): void => {
  try {
    globalThis.localStorage?.setItem(
      fallbackStorageKey(accountId, projectId),
      "1",
    );
  } catch {
  }
};

export const clearBoardRevocationTombstone = (
  accountId: UserId | number,
  projectId: ProjectId | number,
): void => {
  quarantined.delete(tombstoneKey(accountId, projectId));
  try {
    globalThis.localStorage?.removeItem(
      fallbackStorageKey(accountId, projectId),
    );
  } catch {
  }
};

export const isBoardRevocationTombstoned = (
  accountId: UserId | number,
  projectId: ProjectId | number,
): boolean =>
  quarantined.has(tombstoneKey(accountId, projectId)) ||
  readFallbackFlag(accountId, projectId);
