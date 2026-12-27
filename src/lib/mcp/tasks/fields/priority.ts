import { forwardedRefusal, ServerError } from '@/lib/api/refusal';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function updateTaskPriority(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { priorityConstant, baseUrl, authCookieHeader, ctx, strictSideEffectFailures } = context;
    if (priorityConstant) {
        const priorityApiUrl = `${baseUrl}/api/priority/setPriority`
        const priorityResponse = await fetch(priorityApiUrl, {
            method: 'POST',
            redirect: 'manual',
            headers: {
                'Content-Type': 'application/json',
                'Cookie': authCookieHeader
            },
            body: JSON.stringify({
                taskId: task.id,
                priority_index: priorityConstant.priority_index,
                Priority_Value: priorityConstant.Priority_Value,
                agentId: ctx.agentId || undefined
            })
        })
        
        if (!priorityResponse.ok) {
            console.warn(`[MCP Update Task] Failed to update priority for task ${task.id}`)
            if (strictSideEffectFailures) {
                const message = `Priority update failed: ${priorityResponse.status}`
                const errorData = await priorityResponse.json().catch((error: unknown) => {
                    console.warn('[MCP Update Task] Could not parse the priority error response', error instanceof Error ? error.name : 'unknown')
                    return null
                })
                const code = (errorData as { code?: unknown } | null)?.code
                throw (typeof code === 'string' ? forwardedRefusal(priorityResponse.status, code, message, 'priority') : null) ?? new ServerError(message)
            }
        }
    }
}
