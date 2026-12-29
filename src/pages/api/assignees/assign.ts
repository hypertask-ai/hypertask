import type { UserId, ProjectId, TaskId } from "@/lib/ids";
import { agentIdSchema, userIdSchema } from "@/lib/identity";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import assigneesAssign, {
  type AssigneeIntent,
} from "@/utils/controllers/assignees/assign";
import prisma from "@/lib/prisma";
import { broadcastBoardChange, broadcastTaskChange } from "@/lib/realtime/server";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import type { IUser } from "@/models/model";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method not allowed" });
  }
  try {
    const { userId, taskId, mode, userIds, agentId, intent } = req.body;
    if ((!userId && !agentId) || !taskId)
      return res.status(400).json({ message: "Bad request" });
    if (
      intent !== undefined &&
      !(["assign", "unassign", "toggle"] as const).includes(intent)
    ) {
      return res.status(400).json({ message: "Invalid assignee intent" });
    }

    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, email: true, displayName: true, photoURL: true },
    });
    if (!user) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const currentUser = user as IUser;
    const task = await prisma.task.findFirst({
      where: {
        id: Number(taskId),
        status: { not: "Deleted" },
        project: getProjectWhere(currentUser.id),
      },
      select: { projectId: true },
    });
    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    if (mode && mode === "multiple" && userIds.length > 0) {
      const assignTasks = userIds.map((userId_: number) =>
        assigneesAssign(currentUser, userIdSchema.parse(userId_), taskId, agentId == null ? undefined : agentIdSchema.parse(agentId))
      );
      await Promise.all(assignTasks);
      void broadcastBoardChange(task?.projectId as ProjectId | undefined, { originUserId: currentUser.id as UserId });
      void broadcastTaskChange(Number(taskId) as TaskId, { originUserId: currentUser.id as UserId });
      return res.status(200).json({ message: "Success" });
    } else if (mode && !userIds) {
      return res.status(400).json({
        message: "Please provide userIds when assign mode is set to multiple",
      });
    } else {
      const response = await assigneesAssign(
        currentUser,
        userIdSchema.nullish().parse(userId),
        taskId,
        agentId == null ? undefined : agentIdSchema.parse(agentId),
        undefined,
        intent ? { intent: intent as AssigneeIntent } : undefined
      );
      if (response.status === 200) {
        void broadcastBoardChange(task?.projectId as ProjectId | undefined, { originUserId: currentUser.id as UserId });
        void broadcastTaskChange(Number(taskId) as TaskId, { originUserId: currentUser.id as UserId });
      }
      return res.status(response.status).json(response.json);
    }
  } catch (error) {
    console.error("🚀 ~ handler /api/assignees/assign ~ error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
};

export default handler;
