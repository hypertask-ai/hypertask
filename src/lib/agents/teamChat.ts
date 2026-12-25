import type { Agent, Prisma, User } from "@prisma/client";
import { userIdSchema } from "@/lib/ids";
import { accessibleAgentWhere } from "@/lib/agents/visibility";
import { chatAudienceWhere } from "@/lib/agents/chatContentScope";

export function sharedTeamAgentChatWhere(
  viewerId: User["id"],
): Prisma.ChatSessionWhereInput {
  const userId = userIdSchema.parse(viewerId);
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
  viewerId: User["id"],
): Prisma.ChatSessionWhereInput {
  const userId = userIdSchema.parse(viewerId);
  return {
    agentId: { not: null },
    OR: [{ userId }, sharedTeamAgentChatWhere(userId)],
  };
}

export function sharedTeamAgentChatRunWhere(
  principal: { userId: User["id"]; agentId: Agent["id"] | null; source: "agent" | "browser" },
  id: string,
) {
  if (principal.agentId || principal.source !== "browser") return null;
  return {
    id,
    chatSessionId: { not: null },
    chatSession: sharedTeamAgentChatWhere(principal.userId),
  } satisfies Prisma.AgentRunWhereInput;
}
