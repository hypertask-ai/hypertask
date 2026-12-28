import prisma from "@/lib/prisma";
import { markTaskSummariesStale, taskSummaryOnViewEnabled } from "@/app/api/ai/_lib/taskSummaryFreshness";
import type { Team } from "@prisma/client";
import type { UserId, TaskId } from "@/lib/ids";

export async function seedTeamSummaryRefreshesOnCheckout(teamId: Team["id"]): Promise<boolean> {
  try {
    const tasks = await prisma.task.findMany({
      where: { project: { teamId }, status: { not: "Deleted" } },
      select: { id: true, userId: true },
    });
    const owners = new Map<UserId, boolean>();
    for (const task of tasks) {
      if (!owners.has(task.userId as UserId)) {
        owners.set(task.userId as UserId, await taskSummaryOnViewEnabled(task.userId as UserId));
      }
      if (owners.get(task.userId as UserId) !== true) return false;
    }
    const marked = await markTaskSummariesStale(tasks.map((task) => task.id as TaskId));
    return marked === tasks.length;
  } catch (error) {
    console.error("[taskSummaries] Could not mark team summaries out of date", teamId, error);
    return false;
  }
}
