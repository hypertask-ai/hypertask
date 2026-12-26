import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import { broadcastBoardChange } from "@/lib/realtime/server";

const BOARD_ACTIVITY_BROADCAST_WINDOW_MS = 15_000;
const MAX_TRACKED_CARDS = 500;
const lastBoardActivityBroadcast = new Map<string, number>();

export function shouldBroadcastBoardActivity(
  projectId: ProjectId | number,
  taskId: TaskId | number,
  now: number = Date.now(),
  last: Map<string, number> = lastBoardActivityBroadcast,
): boolean {
  const key = `${projectId}:${taskId}`;
  const previous = last.get(key);
  if (previous !== undefined && now - previous < BOARD_ACTIVITY_BROADCAST_WINDOW_MS) return false;
  if (last.size >= MAX_TRACKED_CARDS) {
    for (const [entryKey, at] of last) {
      if (now - at >= BOARD_ACTIVITY_BROADCAST_WINDOW_MS) last.delete(entryKey);
    }
  }
  last.set(key, now);
  return true;
}

type BoardRefreshDeps = {
  broadcast: (projectId: ProjectId | number, options: { originUserId: UserId | number }) => Promise<unknown>;
  shouldBroadcast: (projectId: ProjectId | number, taskId: TaskId | number) => boolean;
};

const defaultDeps: BoardRefreshDeps = {
  broadcast: broadcastBoardChange,
  shouldBroadcast: shouldBroadcastBoardActivity,
};

export async function refreshBoardForAgentRun(
  projectId: ProjectId | number,
  originUserId: UserId | number,
  options: { lifecycle: boolean; taskId?: TaskId | number },
  deps: BoardRefreshDeps = defaultDeps,
): Promise<boolean> {
  if (!options.lifecycle && !deps.shouldBroadcast(projectId, options.taskId ?? 0)) return false;
  await deps.broadcast(projectId, { originUserId });
  return true;
}
