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

export function sharedTeamAgentChatRunWhere(
  principal: { userId: number; agentId: string | null; source: "agent" | "browser" },
  id: string,
) {
  if (principal.agentId || principal.source !== "browser") return null;
  return {
    id,
    chatSessionId: { not: null },
    chatSession: sharedTeamAgentChatWhere(principal.userId),
  } satisfies Prisma.AgentRunWhereInput;
}
