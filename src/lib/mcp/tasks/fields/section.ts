import { toErrorMessage } from "@/lib/api/errorMessage";
import { RefusalError } from '@/lib/api/refusal';
import { projectIdSchema, type ProjectId } from '@/lib/ids';
import { boardColumnsLine, visibleBoardColumns } from '@/lib/mcp/boards/sectionLookup';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

const columnLines = new WeakMap<TaskUpdateFieldContext, Map<ProjectId, Promise<string>>>();

function columnLine(context: TaskUpdateFieldContext, projectId: ProjectId): Promise<string> {
    let lines = columnLines.get(context);
    if (!lines) {
        lines = new Map();
        columnLines.set(context, lines);
    }
    const cached = lines.get(projectId);
    if (cached) return cached;
    const line = visibleBoardColumns(projectId).then(boardColumnsLine);
    lines.set(projectId, line);
    return line;
}

export async function updateTaskSection(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { requestBody, sectionInfo, baseUrl, ctx, authCookieHeader } = context;
    const fetchOpts = {
        headers: {
            'Content-Type': 'application/json',
            'Cookie': authCookieHeader
        }
    }
    if (requestBody.sectionId && sectionInfo && sectionInfo.projectId === task.projectId) {
        const moveTaskUrl = `${baseUrl}/api/tasks/moveTask`
        const moveResponse = await fetch(moveTaskUrl, {
            method: 'PUT',
            redirect: 'manual',
            ...fetchOpts,
            body: JSON.stringify({
                taskId: task.id,
                section_title: sectionInfo.section_title,
                sectionId: requestBody.sectionId,
                projectId: task.projectId,
                agentId: ctx.agentId || undefined,
                expectedSectionId: requestBody.expected_section_id,
                expectedUpdatedAt: requestBody.expected_updated_at
            })
        })
        if (!moveResponse.ok) {
            const errorData = await moveResponse.json().catch((error: unknown) => {
                console.warn('[mcp move task] unreadable error response', { errorName: error instanceof Error ? error.name : 'UnknownError' })
                return null
            })
            const error = new Error(
                toErrorMessage(
                    errorData,
                    `Move task failed: ${moveResponse.status}`
                )
            )
            if (moveResponse.status >= 400 && moveResponse.status < 500) {
                const message = error.message
                switch (moveResponse.status) {
                    case 401: throw new RefusalError({ status: 401, reason: 'unauthorized', field: 'sectionId', message })
                    case 403: throw new RefusalError({ status: 403, reason: 'forbidden', field: 'sectionId', message })
                    case 404: throw new RefusalError({ status: 404, reason: 'not_found', field: 'sectionId', message })
                    case 409: throw new RefusalError({ status: 409, reason: 'task_move_refused', message })
                    case 413: throw new RefusalError({ status: 413, reason: 'payload_too_large', field: 'sectionId', message })
                    case 429: throw new RefusalError({ status: 429, reason: 'rate_limited', message })
                    default: throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'sectionId', message })
                }
            }
            throw error
        }
        await moveResponse.json().catch((error: unknown) => {
            console.warn('[mcp move task] unreadable success response', { errorName: error instanceof Error ? error.name : 'UnknownError' })
            return null
        })
    } else if (requestBody.sectionId && sectionInfo && sectionInfo.projectId !== task.projectId) {
        throw new RefusalError({
            status: 400, reason: 'invalid_field', field: 'sectionId',
            message: `sectionId must be a column on the task's own board. Use hypertask_move_task_between_boards to move a task to another board.${await columnLine(context, projectIdSchema.parse(task.projectId))}`,
        })
    } else if (requestBody.sectionId && !sectionInfo) {
        throw new RefusalError({
            status: 400, reason: 'invalid_field', field: 'sectionId',
            message: `sectionId does not match a column. Pass a column id from the task's own board.${await columnLine(context, projectIdSchema.parse(task.projectId))}`,
        })
    }
}
