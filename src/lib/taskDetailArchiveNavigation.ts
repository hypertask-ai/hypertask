import type { UserId, ProjectId, TaskId } from "@/lib/ids";

export type TaskPlaylistNavigation = "next" | "back" | "stay";
export type TaskArchiveNavigationOutcome = "navigated" | "stayed";

export type TaskPlaylistIdentity = {
  projectId: ProjectId;
  uniqueIndex: number | string;
};

export function shouldAdvanceAfterNotificationArchive(
  inboxFlow: string | null | undefined,
): boolean {
  return inboxFlow === "true";
}

export type InboxMessage = {
  id: number | string;
  taskId: TaskId;
  projectId: ProjectId;
  userId: UserId;
  status: string;
  waitingOnSynthetic?: boolean;
};

export function inboxMessageForTask<T extends InboxMessage>(
  inboxMessages: T[] | undefined,
  task: { id?: TaskId; projectId?: ProjectId } | null | undefined,
  userId: UserId | null | undefined,
  blockedInboxArchive = false,
): T | undefined {
  return inboxMessages?.find(
    (message) =>
      message.taskId === task?.id &&
      message.projectId === task?.projectId &&
      message.userId === userId &&
      message.status === "Normal" &&
      ((blockedInboxArchive && message.waitingOnSynthetic === true && String(message.id) === `-${message.taskId}`) ||
        (!message.waitingOnSynthetic &&
          Number.isSafeInteger(Number(message.id)) &&
          Number(message.id) > 0)),
  );
}

export function nextRemainingInboxTask<T extends TaskPlaylistIdentity>(
  playlist: T[],
  currentTask: TaskPlaylistIdentity,
): T | undefined {
  const currentIndex = playlist.findIndex(
    (task) =>
      String(task.projectId) === String(currentTask.projectId) &&
      String(task.uniqueIndex) === String(currentTask.uniqueIndex),
  );
  return currentIndex === -1 ? playlist[0] : playlist[currentIndex + 1];
}

export function resolveTaskPlaylistNavigation({
  indexOf,
  playlistLength,
  remindMe,
  inboxFlow,
  hasNextInboxTask,
}: {
  indexOf: number;
  playlistLength: number;
  remindMe?: boolean;
  inboxFlow?: boolean;
  hasNextInboxTask?: boolean;
}): TaskPlaylistNavigation {
  if (playlistLength <= 0) return "back";

  const isLast = indexOf === playlistLength - 1;
  const isMissing = indexOf === -1;

  if (isMissing && inboxFlow) return hasNextInboxTask ? "next" : "back";
  if (!isLast && !isMissing) return "next";
  if (isLast || playlistLength === 1) return "back";
  if (remindMe) return "back";
  return "stay";
}

export function shouldApplyLocalArchivedStatus({
  isUnarchiving,
  navigationOutcome,
}: {
  isUnarchiving: boolean;
  navigationOutcome: TaskArchiveNavigationOutcome;
}): boolean {
  return !isUnarchiving && navigationOutcome === "stayed";
}
