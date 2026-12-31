import { isPlanLimitReachedError, planLimitResponse } from '@/lib/planLimits';
import { refusalOf } from '@/lib/api/refusal';
import { toErrorMessage } from '@/lib/api/errorMessage';
import { PullRequestLinkError } from '@/lib/pullRequests/taskPullRequests';
import { UpdateTaskPersistenceError, type TaskUpdateResult, type TaskUpdateTarget } from './types';

export type FailedTaskUpdate = Extract<TaskUpdateResult, { success: false }>;

export function failedTaskUpdate(error: unknown, task: TaskUpdateTarget): FailedTaskUpdate {
    if (isPlanLimitReachedError(error)) {
        const refusal = planLimitResponse(error);
        return { ...refusal.body, taskId: task.id, status: refusal.status };
    }
    const refusal = refusalOf(error)
    const codedError = error instanceof PullRequestLinkError ? error : refusal
        ? {
            status: refusal.status,
            code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : refusal.reason,
            ...('field' in refusal ? { field: refusal.field } : {}),
        }
        : null
    const refusalField = (codedError as { field?: unknown } | null)?.field
    const callerMistake = codedError !== null && codedError.status < 500
    const log = callerMistake ? console.warn : console.error
    log(`[MCP Update Task] ${callerMistake ? 'Refused update of' : 'Error updating'} task ${task.id}:`, error)
    return {
        success: false,
        taskId: task.id,
        error: toErrorMessage(error, 'Unknown error'),
        ...(codedError
            ? { status: codedError.status, code: codedError.code, ...(typeof refusalField === 'string' ? { field: refusalField } : {}) }
            : {}),
    }
}

export function everyTaskFailed(failedTasks: FailedTaskUpdate[]): UpdateTaskPersistenceError {
    const errorMessages = failedTasks.map(ft => ft.error).filter(Boolean)
    const isCoded = (failure: FailedTaskUpdate) => failure.status !== undefined && failure.code !== undefined
    const linkFailure = failedTasks.every(isCoded) ? failedTasks[0] : undefined
    const planFailure = failedTasks.find(isPlanLimitReachedError)
    if (isPlanLimitReachedError(planFailure)) {
        const refusal = planLimitResponse(planFailure)
        return new UpdateTaskPersistenceError({ ...refusal.body, tasks: [] }, refusal.status)
    }
    return new UpdateTaskPersistenceError(
        {
            success: false,
            tasks: [],
            error: `Failed to update ${failedTasks.length} task(s). ${errorMessages.length > 0 ? errorMessages[0] : 'Unknown error'}`,
            ...(linkFailure?.code ? { code: linkFailure.code } : {}),
            ...(linkFailure?.field ? { field: linkFailure.field } : {}),
        },
        linkFailure?.status ?? 500,
    )
}
