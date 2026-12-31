import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { getMcpSessionAgentSummary } from "@/lib/mcp/agents";
import prisma from "@/lib/prisma";
import { mapTaskToDetail, taskDetailInclude } from "@/lib/mcp/tasks/mappers";
import { broadcastTaskUpdates } from "@/lib/mcp/tasks/broadcastTaskUpdates";
import type { AgentId, TaskId, UserId } from "@/lib/ids";
import { assertAgentAssignmentChangeAllowed } from "@/lib/mcp/tasks/agentMutationFence";
import { actingAgentSelect } from "@/lib/agents/activityAttribution";
import { UpdateTaskPersistenceError, type TaskUpdateActingAgent, type TaskUpdateFieldContext, type TaskUpdateTarget, type TaskUpdateResult, type UpdateTaskResponse } from './types';
import { everyTaskFailed, failedTaskUpdate } from './failures';
import { assertTaskParent } from './parent';
import { updateTaskSection } from './section';
import { updateTaskStatus } from './status';
import { updateTaskText } from './text';
import { updateTaskDueDate } from './dueDate';
import { updateTaskPriority } from './priority';
import { updateTaskEstimate } from './estimate';
import { updateTaskLabels } from './labels';
import { updateTaskContract } from './contract';
import { updateTaskPullRequest } from './pullRequest';
import { updateTaskAssignees } from './assignees';

export async function persistTaskUpdates(context: TaskUpdateFieldContext, tasks: TaskUpdateTarget[]): Promise<UpdateTaskResponse> {
    const { ctx, user, requestBody, hasDueDate } = context;
    const actingAgent = ctx.agentId
        ? await prisma.agent.findUnique({
            where: { id: ctx.agentId, revokedAt: null },
            select: actingAgentSelect,
        })
        : null;
    const updatePromises: Promise<TaskUpdateResult>[] = tasks.map(
        async (task): Promise<TaskUpdateResult> => {
        try {
            const actingAgentId = ctx.agentId
            if (actingAgentId) {
                await prisma.$transaction((tx) =>
                    assertAgentAssignmentChangeAllowed(
                        tx,
                        task.id as TaskId,
                        actingAgentId as AgentId,
                        user.id as UserId,
                        { teamScope: ctx.teamScope },
                    )
                )
            }

            await assertTaskParent(requestBody.parent_task_id, task);
            if (context.removeAgentRefs) {
                const { resolveRemovalAgentIds, removeTaskAgents } = await import('./removeAgents');
                const agentIds = await resolveRemovalAgentIds(context, task);
                await updateTaskStatus(context, task);
                await removeTaskAgents(context, task, agentIds);
            }
            await updateTaskSection(context, task);
            if (!context.removeAgentRefs) await updateTaskStatus(context, task);
            const dueDateValue = hasDueDate
                ? (requestBody.due_date === null ? null : new Date(requestBody.due_date!.trim()))
                : undefined
            await updateTaskText(context, task);
            await updateTaskDueDate(context, task, dueDateValue);
            await updateTaskPriority(context, task);
            await updateTaskEstimate(context, task);
            await updateTaskLabels(context, task, actingAgent as TaskUpdateActingAgent);
            await updateTaskContract(context, task);
            await updateTaskPullRequest(context, task);
            await updateTaskAssignees(context, task);

            return { success: true, taskId: task.id }
        } catch (error) {
            return failedTaskUpdate(error, task)
        }
    })

    const updateResults = await Promise.all(updatePromises)
    const updatedTaskIds = updateResults
        .filter(result => result.success)
        .map(result => result.taskId)
    
    const failedTasks = updateResults.filter(result => !result.success)
    const unexpectedFailures = failedTasks.filter((failure) => !isPlanLimitReachedError(failure))
    if (unexpectedFailures.length > 0) {
        console.warn(`[MCP Update Task] ${unexpectedFailures.length} task(s) failed to update:`, unexpectedFailures)
    }

    if (updatedTaskIds.length === 0) throw everyTaskFailed(failedTasks)

    const updatedTasks = await prisma.task.findMany({
        relationLoadStrategy: "join",
        where: { id: { in: updatedTaskIds }, ...(ctx.teamScope == null ? {} : { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) }) },
        include: taskDetailInclude(user.id as UserId)
    })

    if (updatedTasks.length === 0) {
        return {
            success: true,
            tasks: [],
            message: 'Tasks were updated but could not be retrieved'
        }
    }

    console.log('[MCP Update Task] Tasks updated successfully:', updatedTaskIds)

    const [, sessionAgent] = await Promise.all([
        broadcastTaskUpdates(updatedTasks, user.id),
        getMcpSessionAgentSummary(ctx.agentId, user.id),
    ])

    const mappedTasks = updatedTasks.map((task) => mapTaskToDetail(task, user.id as UserId))
    
    let message = `${updatedTasks.length} task(s) updated successfully`
    if (failedTasks.length > 0) {
        message += ` (${failedTasks.length} task(s) failed)`
    }
    
    const partialPlanFailure = failedTasks.find(isPlanLimitReachedError)
    if (isPlanLimitReachedError(partialPlanFailure)) {
        const refusal = planLimitResponse(partialPlanFailure)
        throw new UpdateTaskPersistenceError({ ...refusal.body, tasks: mappedTasks }, refusal.status)
    }

    const mcpResponse: UpdateTaskResponse = {
        success: true,
        tasks: mappedTasks,
        ...(mappedTasks.length === 1 ? { task: mappedTasks[0] } : {}),
        message,
        ...(failedTasks.length
            ? {
                  failed_tasks: failedTasks.map((failure) => ({
                      taskId: failure.taskId,
                      error: failure.error,
                      status: failure.status,
                      code: failure.code,
                      ...(isPlanLimitReachedError(failure) ? planLimitResponse(failure).body : {}),
                  })),
              }
            : {}),
        ...(sessionAgent ? { agent: sessionAgent } : {}),
    }

    return mcpResponse
    }

