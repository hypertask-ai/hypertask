import type { Task } from "@prisma/client";
import { projectIdSchema, taskIdSchema, type UserId } from "@/lib/ids";
import {
  broadcastBoardChange,
  broadcastTaskChange,
} from "@/lib/realtime/server";

type UpdatedTask = Pick<Task, "id" | "projectId">;

type RealtimeBroadcasters = {
  board: typeof broadcastBoardChange;
  task: typeof broadcastTaskChange;
};

export async function broadcastTaskUpdates(
  tasks: readonly UpdatedTask[],
  originUserId: number,
  broadcasters: RealtimeBroadcasters = {
    board: broadcastBoardChange,
    task: broadcastTaskChange,
  },
): Promise<void> {
  const payload = { originUserId } as { originUserId: UserId };
  const projectIds = [...new Set(tasks.map((task) => projectIdSchema.parse(task.projectId)))];
  const taskIds = tasks.map((task) => taskIdSchema.parse(task.id));

  const results = await Promise.allSettled([
    ...projectIds.map((projectId) => broadcasters.board(projectId, payload)),
    ...taskIds.map((taskId) => broadcasters.task(taskId, payload)),
  ]);

  for (const result of results) {
    if (result.status === "rejected") {
      console.warn("[MCP Update Task] Realtime delivery failed:", result.reason);
    }
  }
}
