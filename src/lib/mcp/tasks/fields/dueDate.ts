import { toErrorMessage } from "@/lib/api/errorMessage";
import { RefusalError } from '@/lib/api/refusal';
import type { UpdateTaskBody, TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export function parseDueDateUpdate(requestBody: UpdateTaskBody): Date | null {
    const value = requestBody.due_date;
    const parsed = value === null ? null : typeof value === 'string' ? new Date(value.trim()) : undefined;
    if (parsed === undefined || (parsed !== null && Number.isNaN(parsed.getTime()))) {
        throw new RefusalError({
            status: 400, reason: 'invalid_field', field: 'due_date',
            message: 'due_date must be a date string or null',
        });
    }
    return parsed;
}

export async function updateTaskDueDate(context: TaskUpdateFieldContext, task: TaskUpdateTarget, dueDateValue: Date | null | undefined) {
    const { requestBody, hasDueDate, baseUrl, ctx, authCookieHeader } = context;
    const fetchOpts = {
        headers: {
            'Content-Type': 'application/json',
            'Cookie': authCookieHeader
        }
    }
    if (hasDueDate) {
        const setDueDateUrl = `${baseUrl}/api/tasks/setDueDate`
        const dueDateResponse = await fetch(setDueDateUrl, {
            method: 'POST',
            redirect: 'manual',
            ...fetchOpts,
            body: JSON.stringify({
                taskId: task.id,
                dueDate: dueDateValue ?? null,
                agentId: ctx.agentId || undefined,
            }),
        })
        if (!dueDateResponse.ok) {
            const errorData = await dueDateResponse.json().catch(() => null)
            throw new Error(
                toErrorMessage(
                    errorData,
                    `Due date update failed: ${dueDateResponse.status}`
                )
            )
        }
        await dueDateResponse.json().catch(() => null)
    }
}
