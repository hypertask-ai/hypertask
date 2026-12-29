import type { UserId, ProjectId } from "@/lib/ids";

type MyTasksViewMemory = {
  viewId?: number | null;
  defaultViewId?: number | null;
  boardId?: ProjectId | null;
};

const storageKey = (userId: UserId) => `htpr-6938-my-tasks:${userId}`;
const validId = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);

export function readMyTasksViewMemory(userId: UserId): MyTasksViewMemory {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey(userId)) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return {
      ...(validId(value.viewId) && validId(value.defaultViewId)
        ? { viewId: value.viewId, defaultViewId: value.defaultViewId } : {}),
      ...(validId(value.boardId) ? { boardId: value.boardId as ProjectId | null } : {}),
    };
  } catch {
    return {};
  }
}

export function rememberMyTasksView(userId: UserId, selection: MyTasksViewMemory): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify({
      ...readMyTasksViewMemory(userId), ...selection,
    }));
  } catch (error) {
    console.warn("[myTasksViewMemory] Could not save the My Tasks view", error instanceof Error ? error.message : String(error));
  }
}
