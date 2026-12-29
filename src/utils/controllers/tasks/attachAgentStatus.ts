import type { ProjectId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { AGENT_STATUS_MAX_AGE_MS } from "@/lib/agentStatus/chip";
import { isAgentVisibleToUser } from "@/lib/agents/visibility";

export type AgentStatusSummary = {
  agentName: string;
  at: string;
};

export { AGENT_STATUS_MAX_AGE_MS };

type TaskWithId = { id: number };

type AgentStatusViewer = {
  userId: number;
  projectId?: number;
};

export const attachAgentStatus = async <T extends TaskWithId>(
  tasks: T[],
  now: number = Date.now(),
  viewer?: AgentStatusViewer,
): Promise<Array<T & { agentStatus: AgentStatusSummary | null }>> => {
  const runs = tasks.length
    ? await prisma.agentRun.findMany({
        where: {
          taskId: { in: tasks.map((task) => task.id) },
          status: "ACTIVE",
          lastActivityAt: { gte: new Date(now - AGENT_STATUS_MAX_AGE_MS) },
        },
        orderBy: { lastActivityAt: "desc" },
        select: {
          taskId: true,
          lastActivityAt: true,
          agent: {
            select: {
              displayName: true,
              userId: true,
              visibility: true,
              members: viewer?.projectId !== undefined
                ? { where: { projectId: viewer.projectId }, select: { projectId: true } }
                : { select: { projectId: true } },
            },
          },
        },
        relationLoadStrategy: "join",
      })
    : [];
  const byTask = new Map<number, AgentStatusSummary>();
  for (const run of runs) {
    if (run.taskId == null || byTask.has(run.taskId)) continue;
    if (viewer && !isAgentVisibleToUser(run.agent, viewer.userId as UserId, viewer.projectId as ProjectId | undefined)) continue;
    byTask.set(run.taskId, {
      agentName: run.agent.displayName,
      at: run.lastActivityAt.toISOString(),
    });
  }
  return tasks.map((task) => ({
    ...task,
    agentStatus: byTask.get(task.id) ?? null,
  }));
};
