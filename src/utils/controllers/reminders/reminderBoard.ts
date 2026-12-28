import type { SessionUser } from "@/lib/auth/getSessionUser";
import { HTPR_11137_DIGEST_REMINDER_FIX_FLAG, isFeatureEnabled } from "@/lib/flags";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

type FindReminderBoard = (taskId: number) => Promise<unknown>;

export async function reminderBoardFinder(session: SessionUser, requestedBoard: unknown): Promise<FindReminderBoard | null> {
  const useTaskBoard = await isFeatureEnabled(HTPR_11137_DIGEST_REMINDER_FIX_FLAG, session.userId);
  if (useTaskBoard) {
    return async (taskId) => {
      const task = await prisma.task.findUnique({
        where: { id: taskId, project: getProjectWhere(session.userId, session.agentId, session.teamScope) },
        select: { projectId: true },
      });
      return task?.projectId;
    };
  }
  return requestedBoard ? async () => requestedBoard : null;
}
