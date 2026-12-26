import type { QueryClient } from "@tanstack/react-query";
import type { INotification } from "@/models/model";
import {
  BOARD_SYNC_PILOT_PARAM,
  getBoardSyncPilotEnabled,
} from "@/lib/boardSync/pilot";
import {
  buildInboxQueryCache,
  type InboxQueryPayload,
} from "@/utils/helperFunctions/helperFunctions";
import {
  isInboxReadModelRevision,
  reserveInboxReadModelRevision,
} from "./revision";
import {
  applyInboxReadModelMutation,
  type InboxReadModelMutation,
} from "./mutation";

const localReadModelEnabled = (): boolean => {
  if (typeof window === "undefined") return false;
  const parameter = new URLSearchParams(window.location.search).get(
    BOARD_SYNC_PILOT_PARAM,
  );
  return getBoardSyncPilotEnabled(parameter);
};

const persistRevisionFence = async (
  accountId: number,
  revision: NonNullable<InboxQueryPayload["readModelRevision"]>,
): Promise<void> => {
  try {
    const { writeInboxReadModelRevisionFence } =
      await import("./indexedDbReadModel");
    await writeInboxReadModelRevisionFence({ accountId, revision });
  } catch (error) {
    console.warn("[inbox-sync] Could not save the revision fence", error instanceof Error ? error.name : "unknown");
  }
};

const asReadModelPayload = (payload: InboxQueryPayload) => {
  if (!isInboxReadModelRevision(payload.readModelRevision)) return null;
  return {
    revision: payload.readModelRevision,
    notifications: payload.notifications,
    splitsNoImportant: payload.splitsNoImportant,
    showImportantSplit: payload.showImportantSplit,
  };
};

const asOptimisticQueryPayload = (
  accountId: number,
  payload: NonNullable<ReturnType<typeof asReadModelPayload>>,
): InboxQueryPayload =>
  buildInboxQueryCache(
    payload.notifications,
    payload.splitsNoImportant,
    payload.showImportantSplit,
    {
      accountId,
      dataOrigin: "optimistic",
      readModelRevision: payload.revision,
    },
  );

export const updateInboxOptimistically = ({
  queryClient,
  queryKey,
  accountId,
  mutation,
}: {
  queryClient: QueryClient;
  queryKey: readonly unknown[];
  accountId: number;
  mutation: InboxReadModelMutation;
}): InboxQueryPayload | null => {
  const current = queryClient.getQueryData<InboxQueryPayload>(queryKey);
  if (
    !current ||
    (current.accountId != null && current.accountId !== accountId)
  ) {
    return null;
  }
  const currentPayload = asReadModelPayload(current);
  if (!currentPayload) {
    const legacyBase = {
      ...current,
      splitsNoImportant: current.splitsNoImportant ?? [],
      showImportantSplit: current.showImportantSplit ?? false,
    };
    const immediateLegacyPayload = applyInboxReadModelMutation(
      legacyBase,
      mutation,
    );
    const legacyQueryPayload = buildInboxQueryCache(
      immediateLegacyPayload.notifications,
      immediateLegacyPayload.splitsNoImportant,
      immediateLegacyPayload.showImportantSplit,
      {
        accountId: current.accountId,
        dataOrigin: current.dataOrigin,
        readModelRevision: current.readModelRevision,
      },
    );
    queryClient.setQueryData(queryKey, legacyQueryPayload);
    return legacyQueryPayload;
  }

  const revision = reserveInboxReadModelRevision(accountId);
  if (localReadModelEnabled()) {
    void persistRevisionFence(accountId, revision);
  }
  const immediatePayload = applyInboxReadModelMutation(
    {
      ...currentPayload,
      revision,
    },
    mutation,
  );
  const immediateQueryPayload = asOptimisticQueryPayload(
    accountId,
    immediatePayload,
  );
  queryClient.setQueryData(queryKey, immediateQueryPayload);
  return immediateQueryPayload;
};

export const restoreInboxAfterUndo = async ({
  queryClient,
  queryKey,
  accountId,
  notification,
  beforeNotificationId,
  afterNotificationId,
}: {
  queryClient: QueryClient;
  queryKey: readonly unknown[];
  accountId: number;
  notification: INotification;
  beforeNotificationId: string | null;
  afterNotificationId: string | null;
}): Promise<void> => {
  updateInboxOptimistically({
    queryClient,
    queryKey,
    accountId,
    mutation: {
      type: "restore",
      notification,
      beforeNotificationId,
      afterNotificationId,
    },
  });
  await queryClient
    .refetchQueries({ queryKey, exact: true })
    .catch((error: unknown) => {
      console.warn("[inbox-sync] Could not refetch the inbox", error instanceof Error ? error.name : "unknown");
    });
};
