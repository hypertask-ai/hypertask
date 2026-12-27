import { logDesktopCliResponse } from "@/lib/auth/desktopCliTokenUser";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { createFollowerService } from "@/utils/controllers/followers/createFollowerService";
import { checkIfBoardMember } from "@/utils/controllers/tasks/getSharedTask";

const positiveId = z.number().int().positive();

const createFollowerBodySchema = z
  .strictObject({
    taskId: positiveId,
    targetUserId: positiveId.optional(),
    userId: positiveId.optional(),
    agentId: z.string().trim().min(1).optional(),
    commentId: positiveId.optional(),
    mentionById: positiveId.nullish(),
  })
  .refine(
    ({ targetUserId, userId }) =>
      targetUserId === undefined || userId === undefined || targetUserId === userId,
    { message: "targetUserId and userId must match" },
  )
  .refine(
    ({ targetUserId, userId, agentId }) =>
      (targetUserId ?? userId) === undefined ? agentId !== undefined : agentId === undefined,
    { message: "Provide one person or one agent to add as follower" },
  );

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse,
) => {
  if (req.method === "POST") {
    const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
  logDesktopCliResponse(session, req, res);
    if (!session) {
      return res
        .status(401)
        .json({ error: "Unauthorized", code: "SESSION_REQUIRED" });
    }

    const parsed = createFollowerBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ message: parsed.error.issues[0]?.message ?? "Invalid follower request." });
    }
    const { taskId, targetUserId, userId, agentId, commentId, mentionById } = parsed.data;
    const actorUserId = session.userId;
    if (mentionById != null && mentionById !== actorUserId) {
      return res
        .status(403)
        .json({ message: "Followers can only be added as the signed-in user." });
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true },
    });
    if (!task) return res.status(404).json({ message: "Task not found." });

    const actorBoardAccess = await checkIfBoardMember(actorUserId, task.projectId);
    if (actorBoardAccess === 201) {
      return res.status(403).json({ message: "User does not belong in this board." });
    }
    if (actorBoardAccess !== 200) {
      return res.status(404).json({ message: "Board not found." });
    }

    const result = await createFollowerService({
      userId: targetUserId ?? userId,
      taskId,
      mentionById: actorUserId,
      agentId: agentId ?? null,
      commentId,
      fromAgentId: session.agentId,
    });
    return res.status(result.status).json(result.body);
  } else {
    res.status(405).json({ message: "Method not allowed" });
  }
};

export default handler;
