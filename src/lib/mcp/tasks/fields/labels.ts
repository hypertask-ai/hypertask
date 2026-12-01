import { mutateTaskLabels, resolveLabelIds, setTaskLabels } from "@/lib/mcp/tasks/services";
import type { TaskUpdateFieldContext, TaskUpdateTarget, TaskUpdateActingAgent } from './types';

function requestedLabelIds(context: TaskUpdateFieldContext): (string | number)[] {
    const { requestBody, hasLabels, hasLabelMutation } = context;
    return [
        ...(hasLabels ? requestBody.labels ?? [] : []),
        ...(hasLabelMutation
            ? [
                  ...(requestBody.add_labels ?? []),
                  ...(requestBody.remove_labels ?? []),
                  ...(requestBody.skip_if_labels_present ?? []),
              ]
            : []),
    ];
}

export async function validateTaskLabels(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const labelIds = requestedLabelIds(context);
    if (labelIds.length) await resolveLabelIds(task.projectId, labelIds);
}

export async function updateTaskLabels(context: TaskUpdateFieldContext, task: TaskUpdateTarget, actingAgent: TaskUpdateActingAgent) {
    const { requestBody, hasLabels, hasLabelMutation, userObj } = context;
    if (hasLabels) {
        try {
            await setTaskLabels(
                task.id,
                task.projectId,
                requestBody.labels!,
                userObj,
                actingAgent,
                context.ctx.teamScope
            );
        } catch (labelError) {
            console.warn(`[MCP Update Task] Failed to update labels for task ${task.id}:`, labelError);
            throw labelError;
        }
    }

    if (hasLabelMutation) {
        try {
            await mutateTaskLabels(
                task.id,
                task.projectId,
                {
                    add: requestBody.add_labels,
                    remove: requestBody.remove_labels,
                    skipIfPresent: requestBody.skip_if_labels_present,
                },
                userObj,
                actingAgent,
                context.ctx.teamScope
            );
        } catch (labelError) {
            console.warn(`[MCP Update Task] Failed to mutate labels for task ${task.id}:`, labelError);
            throw labelError;
        }
    }
}
