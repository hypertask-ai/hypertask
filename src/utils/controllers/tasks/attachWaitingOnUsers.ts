import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import {
  presentWaitingAgent,
  type WaitingAgentRecord,
} from "@/lib/tasks/waitingAgentPrivacy";

export type WaitingOnUserSummary = {
  id: number;
  displayName: string | null;
  photoURL: string | null;
};

type TaskWithWaitingOnUserId = {
  waitingOnUserId?: number | null;
  waitingOnAgentId?: string | null;
  projectId?: number;
};

export const attachWaitingOnUsers = async <T extends TaskWithWaitingOnUserId>(
  tasks: T[],
  viewerUserId?: number,
): Promise<Array<T & { waitingOnUser: WaitingOnUserSummary | null }>> => {
  const userIds = [
    ...new Set(
      tasks.flatMap((task) =>
        task.waitingOnUserId == null ? [] : [task.waitingOnUserId],
      ),
    ),
  ];
  const agentIds = viewerUserId == null
    ? []
    : [
        ...new Set(
          tasks.flatMap((task) => (task.waitingOnAgentId ? [task.waitingOnAgentId] : [])),
        ),
      ];
  const projectIds = agentIds.length === 0
    ? []
    : [
        ...new Set(
          tasks.flatMap((task) => (task.projectId == null ? [] : [task.projectId])),
        ),
      ];
  const [users, agents] = await Promise.all([
    userIds.length
      ? prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, displayName: true, photoURL: true },
        })
      : Promise.resolve([]),
    viewerUserId != null && agentIds.length > 0
      ? prisma.agent.findMany({
          where: { id: { in: agentIds } },
          select: {
            id: true,
            displayName: true,
            photoURL: true,
            userId: true,
            visibility: true,
            members: {
              where: { projectId: { in: projectIds }, status: "Accepted" },
              select: { projectId: true },
            },
          },
          relationLoadStrategy: "join",
        })
      : Promise.resolve([]),
  ]);
  const usersById = new Map(users.map((user) => [user.id, user]));

  const withUsers = tasks.map((task) => ({
    ...task,
    waitingOnUser:
      task.waitingOnUserId == null
        ? null
        : (usersById.get(task.waitingOnUserId) ?? null),
  }));
  if (viewerUserId == null || agentIds.length === 0) return withUsers;
  const agentsById = new Map(agents.map((agent) => [agent.id, agent as unknown as WaitingAgentRecord]));
  return withUsers.map((task) => presentWaitingAgent(
    task as typeof task & { waitingOnAgentId?: AgentId | null; projectId?: ProjectId },
    agentsById,
    viewerUserId as UserId,
  ));
};
