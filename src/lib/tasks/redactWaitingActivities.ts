import prisma from "@/lib/prisma";
import {
  collectWaitingTargets, concealedWaitingNames, hiddenWaitingAgents, redactWaitingOnActivity,
  replaceConcealedNames, type WaitingAgentRecord,
} from "@/lib/tasks/waitingAgentPrivacy";
import type { UserId, ProjectId } from "@/lib/ids";
import type { Project, Task, User } from "@prisma/client";

const accepted = (projectId: ProjectId) => ({ projectId, status: "Accepted" as const });

async function loadWaitingAgents(comments: readonly { activity?: unknown }[], projectId: ProjectId, sharedPrivate: boolean) {
  const targets = collectWaitingTargets(comments);
  if (targets.ids.length === 0 && targets.names.length === 0) return [];
  const ids = targets.ids.length ? [{ id: { in: targets.ids } }] : [];
  const names = targets.names.length ? [{
    displayName: { in: targets.names },
    ...(sharedPrivate ? {} : { visibility: "PRIVATE" as const }),
    members: { some: accepted(projectId) },
  }] : [];
  return prisma.agent.findMany({
    relationLoadStrategy: "join",
    where: sharedPrivate ? { visibility: "PRIVATE", OR: [...ids, ...names] } : { OR: [...ids, ...names] },
    select: {
      id: true, displayName: true, photoURL: true, userId: true, visibility: true,
      members: { where: accepted(projectId), select: { projectId: true } },
    },
  }) as unknown as Promise<WaitingAgentRecord[]>;
}

function applyRedaction<T extends { activity?: unknown }>(
  comments: T[], hiddenIds: ReadonlySet<string>, hiddenNames: ReadonlySet<string>, viewerUserId: UserId,
) {
  return comments.map((comment) => ({
    ...comment,
    activity: redactWaitingOnActivity(comment.activity, hiddenIds, hiddenNames, viewerUserId) as T["activity"],
  }));
}

export async function withPublicWaitingActivities<T extends { activity?: unknown }>(comments: T[], userId: User["id"], projectId: Project["id"]) {
  const targets = collectWaitingTargets(comments);
  if (targets.ids.length === 0 && targets.names.length === 0) return comments;
  const hidden = hiddenWaitingAgents(await loadWaitingAgents(comments, projectId as ProjectId, false), userId as UserId, projectId as ProjectId);
  return applyRedaction(comments, hidden.hiddenIds, hidden.hiddenNames, userId as UserId);
}

export async function concealedWaitingDisplayNames(comments: readonly { activity?: unknown }[], userId: UserId, projectId: ProjectId) {
  const agents = await loadWaitingAgents(comments, projectId, false);
  const hidden = agents.length === 0 ? { hiddenIds: new Set<string>(), hiddenNames: new Set<string>() } : hiddenWaitingAgents(agents, userId, projectId);
  return concealedWaitingNames(comments, hidden.hiddenIds, hidden.hiddenNames, userId);
}

export async function scrubStoredTaskSummary(content: string | null | undefined, taskId: Task["id"], userId: User["id"], projectId: Project["id"]) {
  if (!content) return content;
  const comments = await prisma.comment.findMany({ where: { taskId, activity: { path: ["type"], equals: "TaskWaitingOn" } }, select: { activity: true } });
  const names = await concealedWaitingDisplayNames(comments, userId as UserId, projectId as ProjectId);
  return names.length === 0 ? content : replaceConcealedNames(content, names);
}

export async function redactSharedPrivateWaitingActivities<T extends { activity?: unknown }>(comments: T[], projectId: ProjectId) {
  const targets = collectWaitingTargets(comments);
  if (targets.ids.length === 0 && targets.names.length === 0) return comments;
  const agents = await loadWaitingAgents(comments, projectId, true);
  return applyRedaction(comments, new Set(agents.map((agent) => agent.id)), new Set(agents.flatMap((agent) => (agent.displayName ? [agent.displayName] : []))), 0 as UserId);
}
