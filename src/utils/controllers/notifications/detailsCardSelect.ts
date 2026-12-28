import type { Prisma } from "@prisma/client";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId } from "@/lib/ids";

const nameAndPhoto = { id: true, displayName: true, photoURL: true } as const;

export const detailsCardProjectSelect = {
  timeTrackingEnabled: true,
  stalenessEnabled: true,
  staleWarnDays: true,
  staleHotDays: true,
} satisfies Prisma.ProjectSelect;

export const detailsCardAssignees = (userId: UserId | number) => ({
  where: { OR: [{ agentId: null }, { agent: boardAgentVisibilityWhere(userId as UserId) }] },
  select: { id: true, userId: true, agentId: true, user: { select: nameAndPhoto }, agent: { select: nameAndPhoto } },
}) satisfies Prisma.Task$assigneesArgs;
