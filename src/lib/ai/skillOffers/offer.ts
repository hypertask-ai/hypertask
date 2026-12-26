import type { Project, User } from "@prisma/client";
import type { ProjectId, UserId } from "@/lib/ids";

export async function maybeOfferRepeatedInstruction(args: {
  userId: UserId | User["id"];
  projectId: ProjectId | Project["id"] | null | undefined;
  sessionId: string | null | undefined;
  actingAgentId?: string | null;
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
