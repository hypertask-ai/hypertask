import type { UserId, ProjectId, AgentId } from "@/lib/ids";

export async function maybeOfferRepeatedInstruction(args: {
  userId: UserId | number;
  projectId: ProjectId | number | null | undefined;
  sessionId: string | null | undefined;
  actingAgentId?: AgentId | string | null;
  teamAiSettings?: unknown;
}): Promise<string | null> {
  try {
    const projectId = args.projectId;
    const sessionId = args.sessionId;
    if (!projectId || !sessionId || args.actingAgentId) return null;
    return null;
  } catch (error) {
    console.error("[ai/skill-offers] offer skipped", error);
    return null;
  }
}
