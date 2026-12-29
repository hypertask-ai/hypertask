import type { AgentId, UserId } from '@/lib/ids';
import { forwardedRefusal, RefusalError, ServerError } from '@/lib/api/refusal';
import { agentIdSchema } from "@/lib/identity";
import prisma from "@/lib/prisma";
import { clearHumanAssignees } from "@/utils/controllers/assignees/assign";
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function updateTaskAssignees(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { assigneeUserIds, clearAssignees, userObj, ctx, assignAssignees, request, baseUrl, strictSideEffectFailures } = context;
    if (assigneeUserIds !== undefined) {
        if (assigneeUserIds.length === 0) {
            if (clearAssignees) {
                await clearAssignees({
                    taskId: task.id,
                    user: userObj,
                    agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope,
                });
            } else {
                const clearResult = await clearHumanAssignees(
                    userObj,
                    task.id,
                    ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId),
                    ctx.teamScope
                );
                if (clearResult.status !== 200) {
                    const message = (clearResult.json as { message?: string }).message ??
                            'Failed to clear assignees';
                    throw forwardedRefusal(clearResult.status, (clearResult.json as { code?: string }).code ?? 'invalid_field', message, 'assignee') ?? new ServerError(message);
                }
            }
            return { success: true, taskId: task.id };
        }

        const updateAssignees = async (
            userIds: number[],
            intent: 'assign' | 'unassign'
        ) => {
            if (userIds.length === 0) return;

            try {
                if (assignAssignees) {
                    await assignAssignees({
                        taskId: task.id,
                        projectId: task.projectId,
                        userIds,
                        intent,
                        user: userObj,
                        agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope,
                    });
                    return;
                }

                const mcpAuthorization = request.headers.get('Authorization')
                if (!mcpAuthorization?.startsWith('Bearer ')) {
                    throw new RefusalError({ status: 401, reason: 'unauthorized', message: 'Missing Authorization for assignee update' });
                }
                const assignUrl = `${baseUrl}/api/mcp/assignees/assign`;
                const assignResponse = await fetch(assignUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: mcpAuthorization,
                    },
                    body: JSON.stringify({
                        task_id: task.id,
                        user_ids: userIds,
                        mode: 'multiple',
                        intent,
                    }),
                });
                if (!assignResponse.ok) {
                    const errorData = await assignResponse
                        .json()
                        .catch(() => ({ error: `Failed to ${intent} users` }));
                    const message = (errorData as { error?: string; message?: string }).error ||
                            (errorData as { message?: string }).message ||
                            `${intent === 'assign' ? 'Assign' : 'Unassign'} failed: ${assignResponse.status}`;
                    throw forwardedRefusal(assignResponse.status, (errorData as { code?: string } | null)?.code ?? 'invalid_field', message, 'assignee') ?? new ServerError(message);
                }
                await assignResponse.json().catch((error: unknown) => {
                    console.warn('[MCP Update Task] Could not parse the assignment response', error instanceof Error ? error.name : 'unknown');
                    return null;
                });
            } catch (assignErr) {
                console.warn(
                    `[MCP Update Task] Failed to ${intent} users for task ${task.id}:`,
                    assignErr
                );
                if (strictSideEffectFailures) throw assignErr;
            }
        };

        let currentHumanAssignees: { userId: UserId }[] | null = null;
        try {
            currentHumanAssignees = await prisma.assignees.findMany({
                where: { taskId: task.id, agentId: null },
                select: { userId: true },
            }) as { userId: UserId }[];
        } catch (assigneeReadErr) {
            console.warn(
                `[MCP Update Task] Failed to read assignees for task ${task.id}:`,
                assigneeReadErr
            );
            if (strictSideEffectFailures) throw assigneeReadErr;
        }

        if (!currentHumanAssignees) {
            await updateAssignees(assigneeUserIds, 'assign');
        } else {
            const requestedUserIds = new Set(assigneeUserIds);
            const currentUserIds = new Set<number>(
                currentHumanAssignees.map((assignee) => assignee.userId)
            );
            const userIdsToUnassign = [...currentUserIds].filter(
                (userId) => !requestedUserIds.has(userId)
            );
            const userIdsToAssign = assigneeUserIds.filter(
                (userId) => !currentUserIds.has(userId)
            );

            await updateAssignees(userIdsToUnassign, 'unassign');
            await updateAssignees(userIdsToAssign, 'assign');
        }
    }
    return undefined;
}
