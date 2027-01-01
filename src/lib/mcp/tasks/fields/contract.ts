import prisma from "@/lib/prisma";
import type { AgentId, TaskId, UserId } from "@/lib/ids";
import { assertAgentAssignmentChangeAllowed } from "@/lib/mcp/tasks/agentMutationFence";
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function updateTaskContract(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { hasContractFieldUpdate, ctx, user, contractFieldUpdates } = context;
    if (hasContractFieldUpdate) {
        try {
            await prisma.$transaction(async (tx) => {
                await assertAgentAssignmentChangeAllowed(
                    tx,
                    task.id as TaskId,
                    ctx.agentId as AgentId | null,
                    user.id as UserId,
                    { allowHumanOverride: !ctx.agentId, teamScope: ctx.teamScope },
                );
                await tx.task.update({
                    where: { id: task.id },
                    data: { ...contractFieldUpdates, updatedAt: new Date() },
                    select: { id: true },
                });
            });
        } catch (contractFieldError) {
            console.warn(`[MCP Update Task] Failed to update contract fields for task ${task.id}:`, contractFieldError);
            throw contractFieldError;
        }
    }
}
