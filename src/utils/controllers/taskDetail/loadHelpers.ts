import type { ProjectId, UserId } from "@/lib/ids";
import type { PrismaClient } from "@prisma/client";
import type { IComment } from "@/models/model";
import { projectPublicAgent, type PublicAgent } from "@/lib/agents/publicAgent";
import { isAgentVisibleToUser, type AgentVisibility } from "@/lib/agents/visibility";

type Db = Pick<PrismaClient, "$queryRaw">;

export function publicWaitingAgent(
  agent: {
    id: string;
    displayName: string | null;
    photoURL: string | null;
    userId: number;
    visibility: AgentVisibility;
    members: readonly { projectId: number }[];
  } | null,
  userId: number,
  projectId: number,
) {
  if (!agent || !isAgentVisibleToUser(agent, userId as UserId, projectId as ProjectId)) return null;
  return { id: agent.id, displayName: agent.displayName, photoURL: agent.photoURL };
}

export function projectVisibleTaskAgent(
  agent:
    | (PublicAgent & {
        visibility: AgentVisibility;
        members: readonly { projectId: number }[];
      })
    | null,
  userId: number,
  projectId: number,
): PublicAgent | null {
  if (!agent || !isAgentVisibleToUser(agent, userId as UserId, projectId as ProjectId)) return null;
  return projectPublicAgent(agent) as PublicAgent;
}

export function parseProjectSlug(projectSlug: string): number {
  return parseInt(projectSlug.split("-")[1], 10);
}

export function parseDetailSlug(
  slug: string[] | undefined
): { projectId: number; uniqueIndex: number } | null {
  const projectId = parseProjectSlug(slug?.[0] ?? "");
  const uniqueIndex = parseInt(slug?.[1] ?? "", 10);
  if (!Number.isInteger(projectId) || !Number.isInteger(uniqueIndex)) return null;
  return { projectId, uniqueIndex };
}

export function applyDurableAgentAttribution(comments: IComment[]) {
  return comments.map((comment) => {
    const row = comment as IComment & {
      hasLiveAgentRow?: boolean;
      storedAgentDisplayName?: string | null;
    };
    const stored = row.storedAgentDisplayName?.trim();
    const agentDisplayName =
      !row.hasLiveAgentRow && stored
        ? stored
        : comment.agentDisplayName;
    const { hasLiveAgentRow: _hasLive, storedAgentDisplayName: _stored, ...rest } = row;
    return { ...rest, agentDisplayName } as IComment;
  });
}

export function legacyDescriptionReactions(db: Db, descriptionId: string) {
  if (!descriptionId) return Promise.resolve([]);
  return db.$queryRaw`
    SELECT r."emoji", COUNT(r.id)::text AS "count", r."unified", JSONB_AGG(u.*) AS "users"
    FROM "Reaction" r JOIN "User" u ON r."userId" = u.id
    WHERE r."descriptionId" = ${descriptionId} AND r."isDeleted" = false
    GROUP BY r."emoji", r."unified"
  `;
}
