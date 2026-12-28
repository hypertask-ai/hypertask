import prisma from "@/lib/prisma";
import { markTaskSummariesStale, taskSummaryOnViewEnabled } from "@/app/api/ai/_lib/taskSummaryFreshness";
import type { UserId, TeamId, TaskId } from "@/lib/ids";

export async function seedTeamSummaryRefreshesOnCheckout(teamId: TeamId | string): Promise<boolean> {
  try {
    const tasks = await prisma.task.findMany({
      where: { project: { teamId }, status: { not: "Deleted" } },
      select: { id: true, userId: true },
    });
    const owners = new Map<UserId | number, boolean>();
    for (const task of tasks) {
      if (!owners.has(task.userId)) {
        owners.set(task.userId, await taskSummaryOnViewEnabled(task.userId as UserId));
      }
      if (owners.get(task.userId) !== true) return false;
    }
    const marked = await markTaskSummariesStale(tasks.map((task) => task.id as TaskId));
    return marked === tasks.length;
  } catch (error) {
    console.error("[taskSummaries] Could not mark team summaries out of date", teamId, error);
    return false;
  }
}
