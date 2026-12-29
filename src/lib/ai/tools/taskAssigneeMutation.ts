import { agentIdSchema, userIdSchema } from "@/lib/identity";
import { type ProjectAssigneeIdentity, type ToolTaskIdentifierInput, resolveUserIds } from "@/app/api/ai/chat/stream/bulkTools";
import { getProjectMembers } from "@/utils/controllers/projects/getProjectMembers";

import prisma from "@/lib/prisma";
import { buildMcpTaskUrl } from "@/lib/mcp/boards/links";
import assigneesAssign from "@/utils/controllers/assignees/assign";
import { isAgentOnBoard } from "@/utils/controllers/agents/boardMembers";
import { broadcastBoardChange } from "@/lib/realtime/server";

import { buildActivityUser } from "@/lib/ai/tools/helpers";
import { errorMessage } from "@/lib/ai/chatStream/errors";

import type { TaskAssigneeContext, TaskAssigneeTarget } from "./taskAssignees";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";

export function createSingleTaskAssigneeMutation(context: TaskAssigneeContext, input: ToolTaskIdentifierInput & { user_ids?: number[]; users?: (number | string)[] }, intent: "assign" | "unassign", activityUser: ReturnType<typeof buildActivityUser>, getMembers: (projectId: ProjectId) => ReturnType<typeof getProjectMembers>) {
  const { user, actingAgentId } = context;
  return async ({
    identifier,
    resolution: taskResult,
  }: TaskAssigneeTarget) => {
    const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    };
    if (taskResult.error || !taskResult.task) {
      return {
        success: false,
        error: taskResult.error ?? "Task not found or access denied",
      };
    }
    const [taskRead, memberRead, assigneesRead] = await Promise.allSettled([
      prisma.task.findUnique({
        where: { id: taskResult.task.id },
        select: { id: true, title: true, projectId: true, uniqueIndex: true },
      }),
      getMembers(taskResult.task.projectId as ProjectId),
      prisma.assignees.findMany({
        where: { taskId: taskResult.task.id },
        select: { userId: true, agentId: true },
      }),
    ]);
    const task = settledValue(taskRead);
    if (!task) return { success: false, error: "Task not found" };

    const memberResult = task.projectId === taskResult.task.projectId
      ? settledValue(memberRead)
      : await getMembers(task.projectId as ProjectId);
    if (memberResult.error) {
      return { success: false, error: memberResult.error.message };
    }
    const userResolution = resolveUserIds(
      input,
      user.id as UserId,
      memberResult.members as ProjectAssigneeIdentity[]
    );
    const taskFailures: {
      task_id: number;
      title: string;
      url: string;
      user?: number | string;
      agent?: string;
      error: string;
    }[] = userResolution.failures.map((failure) => ({
      task_id: task.id,
      title: task.title,
      url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
      ...failure,
    }));
    const currentAssignees = settledValue(assigneesRead);
    const assignedUserIds = new Set(
      currentAssignees
        .filter((row) => row.agentId === null)
        .map((row) => row.userId)
    );
    const assignedAgentIds = new Set(
      currentAssignees
        .map((row) => row.agentId)
        .filter((agentId): agentId is string => agentId !== null)
    );
    const changedUserIds: number[] = [];
    const changedAgentIds: string[] = [];

    for (const userId of userResolution.userIds) {
      const wasAssigned = assignedUserIds.has(userId);
      let response: Awaited<ReturnType<typeof assigneesAssign>>;
      try {
        response = await assigneesAssign(
          activityUser,
          userIdSchema.parse(userId),
          task.id,
          undefined,
          actingAgentId == null ? undefined : agentIdSchema.parse(actingAgentId),
          { intent }
        );
      } catch (error) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          user: userId,
          error: errorMessage(error),
        });
        continue;
      }
      if (response.status !== 200) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          user: userId,
          error:
            (response.json as { message?: string }).message ??
            `${intent === "assign" ? "Assign" : "Unassign"} failed`,
        });
        continue;
      }

      const responseRows = (
        response.json as { body?: { userId: UserId | number; agentId: AgentId | string | null }[] }
      ).body;
      const nowAssigned = Array.isArray(responseRows)
        ? responseRows.some(
          (row) => row.userId === userId && row.agentId === null
        )
        : intent === "assign";
      if (
        (intent === "assign" && !wasAssigned && nowAssigned) ||
        (intent === "unassign" && wasAssigned && !nowAssigned)
      ) {
        changedUserIds.push(userId);
      }
      if (nowAssigned) assignedUserIds.add(userId);
      else assignedUserIds.delete(userId);
    }

    for (const agentId of userResolution.agentIds) {
      const [ownedAgentRead, onBoardRead] = await Promise.allSettled([
        prisma.agent.findFirst({
          where: { id: agentId, userId: user.id },
          select: { id: true },
        }),
        (async () => isAgentOnBoard(task.projectId, agentId))(),
      ]);
      const ownedAgent = settledValue(ownedAgentRead);
      if (!ownedAgent) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          agent: agentId,
          error: `Agent ${agentId} not found or not owned by you.`,
        });
        continue;
      }
      if (!settledValue(onBoardRead)) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          agent: agentId,
          error: `Agent ${agentId} is not a member of this task's board.`,
        });
        continue;
      }

      const wasAssigned = assignedAgentIds.has(agentId);
      let response: Awaited<ReturnType<typeof assigneesAssign>>;
      try {
        const assignee = { agent_id: agentId };
        response = await assigneesAssign(
          activityUser,
          userIdSchema.parse(user.id),
          task.id,
          agentIdSchema.parse(assignee.agent_id),
          actingAgentId == null ? undefined : agentIdSchema.parse(actingAgentId),
          { intent }
        );
      } catch (error) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          agent: agentId,
          error: errorMessage(error),
        });
        continue;
      }
      if (response.status !== 200) {
        taskFailures.push({
          task_id: task.id,
          title: task.title,
          url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
          agent: agentId,
          error:
            (response.json as { message?: string }).message ??
            `${intent === "assign" ? "Assign" : "Unassign"} failed`,
        });
        continue;
      }

      const responseRows = (
        response.json as { body?: { userId: UserId | number; agentId: AgentId | string | null }[] }
      ).body;
      const nowAssigned = Array.isArray(responseRows)
        ? responseRows.some((row) => row.agentId === agentId)
        : intent === "assign";
      if (
        (intent === "assign" && !wasAssigned && nowAssigned) ||
        (intent === "unassign" && wasAssigned && !nowAssigned)
      ) {
        changedAgentIds.push(agentId);
      }
      if (nowAssigned) assignedAgentIds.add(agentId);
      else assignedAgentIds.delete(agentId);
    }

    void broadcastBoardChange(task.projectId as ProjectId, { originUserId: user.id as UserId });

    return {
      success: true,
      task: {
        task_id: task.id,
        title: task.title,
        url: buildMcpTaskUrl(task.projectId, task.uniqueIndex),
        assignees: [...assignedUserIds],
        agent_assignees: [...assignedAgentIds],
        changed: changedUserIds.length + changedAgentIds.length,
        changed_user_ids: changedUserIds,
        changed_agent_ids: changedAgentIds,
      },
      failures: taskFailures,
    };
  };
}
