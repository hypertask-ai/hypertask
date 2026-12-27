import type { TaskId } from "@/lib/ids";

export function timeQuickLogUrl(boardId: number, taskId: TaskId | number) {
  const params = new URLSearchParams({
    board: String(boardId),
    task: String(taskId),
    add: "1",
  });
  return `/time?${params.toString()}`;
}

export function timeQuickLogTaskUrl(
  taskId: TaskId | number | null | undefined,
  taskBoardId: number | null | undefined,
  ambientBoardId: number | undefined
) {
  const boardId = taskBoardId ?? ambientBoardId;
  return taskId && boardId ? timeQuickLogUrl(boardId, taskId) : null;
}

export function timeQuickLogRequestKey(
  boardId: number | string | undefined,
  taskId: TaskId | string | undefined,
  quickAdd: boolean
) {
  return quickAdd && boardId && taskId ? `${boardId}:${taskId}` : null;
}

export function shouldHydrateTimeQuickLog(
  requestKey: string | null,
  hydratedKey: string | null
) {
  return requestKey !== null && requestKey !== hydratedKey;
}
