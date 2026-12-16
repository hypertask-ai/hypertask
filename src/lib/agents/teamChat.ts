import type { Prisma } from "@prisma/client";
import { accessibleAgentWhere } from "@/lib/agents/visibility";
import { chatAudienceWhere } from "@/lib/agents/chatContentScope";

export function sharedTeamAgentChatWhere(
  userId: number,
): Prisma.ChatSessionWhereInput {
  return {
    ...chatAudienceWhere({ userId }),
    agentId: { not: null },
    OR: [
      { team: { members: { some: { userId, status: "Accepted" } } } },
      { agent: { crossTeamHomeTeamId: { not: null }, userId } },
    ],
    agent: {
      ...accessibleAgentWhere(userId),
      revokedAt: null,
    },
  };
}

export function accessibleAgentChatTurnWhere(
  userId: number,
): Prisma.ChatSessionWhereInput {
  return {
    agentId: { not: null },
    OR: [{ userId }, sharedTeamAgentChatWhere(userId)],
  };
}
