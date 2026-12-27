import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { notificationBoardAccessWhere } from "./boardAccess";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import {
  getInboxTabs,
  type InboxStructuredDataCompact,
} from "@/utils/helperFunctions/helperFunctions";
import { notificationInboxInclude } from "@/utils/controllers/notifications/getAll";

export const agentInboxVisibilityWhere = (
  userId: number,
  window?: { after: Date | null; through: Date },
) =>
  ({
    userId,
    status: "Normal",
    ...(window
      ? {
          createdAt: {
            ...(window.after ? { gt: window.after } : {}),
            lte: window.through,
          },
        }
      : {}),
    OR: [{ task: { status: "Normal", project: { status: "Normal" } } }, { taskId: null }],
  }) satisfies Prisma.NotificationWhereInput;

export type GetStructuredInboxForAgentResult =
  | {
      ok: true;
      structuredData: InboxStructuredDataCompact;
      notifications: Prisma.NotificationGetPayload<{
        include: ReturnType<typeof notificationInboxInclude>;
      }>[];
    }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "internal" };

export async function getStructuredInboxForAgent(params: {
  userId: number;
  agentId: string;
  window?: { after: Date | null; through: Date };
  scopeToAgentBoards?: boolean;
  teamScope?: AgentTokenTeamScope | null;
}): Promise<GetStructuredInboxForAgentResult> {
  const { userId, agentId, window } = params;
  const notificationWhere = params.scopeToAgentBoards || params.teamScope != null
    ? { AND: [agentInboxVisibilityWhere(userId, window), notificationBoardAccessWhere(userId, agentId, params.teamScope)] }
    : agentInboxVisibilityWhere(userId, window);

  try {
    const agent = await prisma.agent.findFirst({
      relationLoadStrategy: "join",
      where: { id: agentId, userId, revokedAt: null },
      include: {
        notificationsToAgent: {
          where: notificationWhere,
          select: { id: true },
          orderBy: {
            createdAt: "desc",
          },
          distinct: ["taskId", "notification_inviteId"],
        },
      },
    });

    if (!agent) {
      return { ok: false, kind: "not_found" };
    }

    const selectedIds = agent.notificationsToAgent.map(({ id }) => id);
    const notifications = selectedIds.length === 0
      ? []
      : await prisma.notification.findMany({
          where: { AND: [{ id: { in: selectedIds } }, notificationWhere] },
          include: notificationInboxInclude(userId),
          orderBy: { createdAt: "desc" },
          relationLoadStrategy: "join",
        });
    const structuredData = getInboxTabs(notifications);

    return {
      ok: true,
      structuredData,
      notifications,
    };
  } catch {
    return { ok: false, kind: "internal" };
  }
}
