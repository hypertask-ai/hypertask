import { clearBoardRevocationTombstone } from "@/lib/boardSync/revocationTombstone";
import type { ProjectId } from "@/lib/ids";

export const clearAllLocalReadModels = async (): Promise<boolean> => {
  const [
    { clearBoardReadModels },
    { clearInboxReadModels },
    { clearCalendarReadModels },
    { clearQueryPersistence },
  ] = await Promise.all([
    import("@/lib/boardSync/indexedDbReadModel"),
    import("@/lib/inboxSync/indexedDbReadModel"),
    import("@/lib/calendarSync/indexedDbReadModel"),
    import("@/utils/queryIndexedDbPersister"),
  ]);
  const results = await Promise.all([
    clearBoardReadModels(),
    clearInboxReadModels(),
    clearCalendarReadModels(),
    clearQueryPersistence(),
  ]);
  return results.every(Boolean);
};

export const clearRevokedBoardReadModel = async (
  accountId: number,
  projectId: ProjectId | number,
): Promise<boolean> => {
  const { revokeBoardReadModel } = await import(
    "@/lib/boardSync/indexedDbReadModel"
  );
  return revokeBoardReadModel(accountId, projectId);
};

export const clearRevokedBoardMarker = async (
  accountId: number,
  projectId: ProjectId | number,
): Promise<void> => {
  clearBoardRevocationTombstone(accountId, projectId);
  const { clearBoardReadModelRevocation } = await import(
    "@/lib/boardSync/indexedDbReadModel"
  );
  await clearBoardReadModelRevocation(accountId, projectId);
};
