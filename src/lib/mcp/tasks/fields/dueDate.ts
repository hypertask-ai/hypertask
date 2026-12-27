import { forwardedRefusal, ServerError } from '@/lib/api/refusal';
import { toErrorMessage } from "@/lib/api/errorMessage";
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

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
            const errorData = await dueDateResponse.json().catch((error: unknown) => {
                console.warn('[MCP Update Task] Could not parse the due date error response', error instanceof Error ? error.name : 'unknown')
                return null
            })
            const message = toErrorMessage(
                errorData,
                `Due date update failed: ${dueDateResponse.status}`
            )
            const code = (errorData as { code?: unknown } | null)?.code
            throw (typeof code === 'string' ? forwardedRefusal(dueDateResponse.status, code, message, 'due_date') : null) ?? new ServerError(message)
        }
        await dueDateResponse.json().catch((error: unknown) => {
            console.warn('[MCP Update Task] Could not parse the due date response', error instanceof Error ? error.name : 'unknown')
            return null
        })
    }
}
