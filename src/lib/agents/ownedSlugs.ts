import type { User } from "@prisma/client";
import { agentIdSchema, userIdSchema, type AgentId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import {
  assignAgentSlugs,
  looksLikeAgentId,
  resolveAgentRef,
} from "@/lib/agents/slug";

async function ownedAgentNames(userId: User["id"]) {
  return prisma.agent.findMany({
    where: { userId: userIdSchema.parse(userId) },
    select: { id: true, displayName: true, createdAt: true },
  });
}

export async function ownedAgentSlugs(
  userId: User["id"],
): Promise<Map<string, string>> {
  return assignAgentSlugs(await ownedAgentNames(userId));
}

export async function resolveOwnedAgent(
  userId: User["id"],
  ref: string,
): Promise<{ id: AgentId; slug: string } | null> {
  const owned = await ownedAgentNames(userId);
  const id =
    looksLikeAgentId(ref) && owned.some((agent) => agent.id === ref)
      ? ref
      : resolveAgentRef(owned, ref);
  if (!id) return null;
  return { id: agentIdSchema.parse(id), slug: assignAgentSlugs(owned).get(id) ?? id };
}
