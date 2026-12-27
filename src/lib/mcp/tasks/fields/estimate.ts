import { forwardedRefusal, ServerError } from '@/lib/api/refusal';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function updateTaskEstimate(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { estimateConstant, baseUrl, authCookieHeader, ctx, strictSideEffectFailures } = context;
    if (estimateConstant) {
        const estimateApiUrl = `${baseUrl}/api/estimate/setEstimate`
        const estimateResponse = await fetch(estimateApiUrl, {
            method: 'POST',
            redirect: 'manual',
            headers: {
                'Content-Type': 'application/json',
                'Cookie': authCookieHeader
            },
            body: JSON.stringify({
                taskId: task.id,
                estimate_index: estimateConstant.estimate_index,
                estimate_value: estimateConstant.estimate_value,
                agentId: ctx.agentId || undefined
            })
        })
        
        if (!estimateResponse.ok) {
            console.warn(`[MCP Update Task] Failed to update estimate for task ${task.id}`)
            if (strictSideEffectFailures) {
                const message = `Estimate update failed: ${estimateResponse.status}`
                const errorData = await estimateResponse.json().catch((error: unknown) => {
                    console.warn('[MCP Update Task] Could not parse the estimate error response', error instanceof Error ? error.name : 'unknown')
                    return null
                })
                const code = (errorData as { code?: unknown } | null)?.code
                throw (typeof code === 'string' ? forwardedRefusal(estimateResponse.status, code, message, 'estimate') : null) ?? new ServerError(message)
            }
        }
    }
}
