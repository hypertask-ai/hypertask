import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import { createHash } from "node:crypto";
import { agentMessageMarker, encodeAgentMessage } from "@/lib/nativeAgent/agentMessageEnvelope";
import prisma from "@/lib/prisma";
import { broadcastInboxChange } from "@/lib/realtime/server";
import type { PlanLimitReachedError } from "@/lib/planLimits";

export async function notifyPlanLimitOwner({
  projectId,
  taskId = null,
  title,
  sourceKey,
  actorUserId,
  error,
}: {
  projectId: ProjectId;
  taskId?: TaskId | null;
  title: string;
  sourceKey?: string;
  actorUserId: UserId;
  error: PlanLimitReachedError;
}): Promise<void> {
  try {
    const key = `plan-limit-notification:${projectId}:${taskId ?? sourceKey ?? title}:${error.limit}`;
    const digest = createHash("sha256").update(key).digest("hex").slice(0, 32);
    const markerId = `plan-limit-${digest.slice(0, 25)}`;
    const message = encodeAgentMessage(markerId, `Could not create the next ticket for "${title}": ${error.message}`);
    const notifiedOwner = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${digest}))`;
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { ownerId: true } });
      const existing = await tx.notification.findFirst({
        where: {
          projectId,
          taskId,
          userId: project.ownerId,
          type: "AgentMessage",
          message: { startsWith: agentMessageMarker(markerId) },
        },
        select: { id: true },
      });
      if (existing) return null;
      await tx.notification.create({
        data: {
          userId: project.ownerId,
          fromUserId: actorUserId,
          projectId,
          taskId,
          type: "AgentMessage",
          directReply: true,
          message,
        },
        select: { id: true },
      });
      return project.ownerId;
    });
    if (notifiedOwner != null) await broadcastInboxChange(notifiedOwner as UserId);
  } catch (notificationError) {
    console.warn("[plan-limit] owner notification failed", { projectId, taskId, notificationError });
  }
}
