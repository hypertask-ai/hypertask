import { logDesktopCliAuthorization } from "@/lib/auth/desktopCliTokenUser";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { allMethods, readJsonBody, res } from "@/lib/api/legacyRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11131_FOLLOWER_LABEL_INTENT_FLAG } from "@/lib/flags/definitions/htpr-11131-follower-label-intent";
import prisma from "@/lib/prisma";
import { createFollowerService } from "@/utils/controllers/followers/createFollowerService";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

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

const legacyBodySchema = z.object({
  taskId: z.any(),
  mentionById: z.any(),
  agentId: z.any(),
  commentId: z.any(),
  fromAgentId: z.any(),
}).partial();

type Session = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;

async function addFollowerAsCaller(session: Session, body: unknown) {
  const parsed = createFollowerBodySchema.safeParse(body);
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

  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      project: {
        status: "Normal",
        AND: [
          projectContentAccessWhere(actorUserId, session.agentId, session.teamScope),
          projectContentAccessWhere(actorUserId),
        ],
      },
    },
    select: { id: true },
  });
  if (!task) return res.status(404).json({ message: "Task not found." });

  const result = await createFollowerService({
    userId: targetUserId ?? userId,
    taskId,
    mentionById: actorUserId,
    agentId: agentId ?? null,
    commentId,
    fromAgentId: session.agentId,
  });
  return res.status(result.status).json(result.body);
}

async function addCallerAsFollower(session: Session, body: unknown) {
  const { taskId, mentionById, agentId, commentId, fromAgentId } = legacyBodySchema.safeParse(body).data ?? {};
  const result = await createFollowerService({
    userId: session.userId,
    taskId,
    mentionById,
    agentId,
    commentId,
    fromAgentId,
  });
  return res.status(result.status).json(result.body);
}

const handler = async (req: NextRequest) => {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });

  const session = await getSessionUser(req.headers);
  if (!session) {
    return res
      .status(401)
      .json({ error: "Unauthorized", code: "SESSION_REQUIRED" });
  }

  const body = await readJsonBody(req);
  const response = (await isFeatureEnabled(HTPR_11131_FOLLOWER_LABEL_INTENT_FLAG, session.userId))
    ? await addFollowerAsCaller(session, body)
    : await addCallerAsFollower(session, body);
  logDesktopCliAuthorization(session, "shared-session", response.status, {
    url: new URL(req.url).pathname,
    method: req.method,
  });
  return response;
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);
