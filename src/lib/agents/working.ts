import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11134_WITH_PROJECT_ACCESS_FLAG } from "@/lib/flags/definitions/htpr-11134-with-project-access";
import prisma from "@/lib/prisma";
import { getProjectWhere, withProjectAccess } from "@/utils/controllers/projects/getAllIncludes";
import type { AgentId, UserId } from "@/lib/ids";

export type TAgentWorkingOn = {
  ticket: string;
  title: string;
  url: string;
  since: string;
  expiresAt: string;
};

export async function workingOnByAgent(
  agentIds: (AgentId | string)[],
  userId: UserId | number,
  actingAgentId?: AgentId | string | null,
): Promise<Map<string, TAgentWorkingOn>> {
  if (agentIds.length === 0) return new Map();

  const keepsAccess = await isFeatureEnabled(HTPR_11134_WITH_PROJECT_ACCESS_FLAG, userId);
  const leases = await prisma.taskLease.findMany({
    relationLoadStrategy: "join",
    where: {
      agentId: { in: agentIds },
      expiresAt: { gt: new Date() },
      task: {
        project: keepsAccess ? withProjectAccess(getProjectWhere(userId), getProjectWhere(userId, actingAgentId)) : {
          ...getProjectWhere(userId),
          AND: [getProjectWhere(userId, actingAgentId)],
        },
      },
    },
    orderBy: { heartbeatAt: "desc" },
    select: {
      agentId: true,
      createdAt: true,
      expiresAt: true,
      task: {
        select: {
          title: true,
          ticketNumber: true,
          uniqueIndex: true,
          projectId: true,
        },
      },
    },
  });

  const byAgent = new Map<string, TAgentWorkingOn>();
  for (const lease of leases) {
    if (!lease.agentId || byAgent.has(lease.agentId)) continue;
    byAgent.set(lease.agentId, {
      ticket: lease.task.ticketNumber ?? String(lease.task.uniqueIndex),
      title: lease.task.title,
      url: `/detail/project-${lease.task.projectId}/${lease.task.uniqueIndex}`,
      since: lease.createdAt.toISOString(),
      expiresAt: lease.expiresAt.toISOString(),
    });
  }
  return byAgent;
}
