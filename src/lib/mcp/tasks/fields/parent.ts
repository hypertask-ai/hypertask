import prisma from '@/lib/prisma';
import { RefusalError } from '@/lib/api/refusal';
import { assertParentTaskOnBoard, ParentTaskCycleError, ParentTaskNotFoundError } from '@/utils/controllers/tasks/parentTaskAccess';
import type { TaskUpdateTarget } from './types';

export async function assertTaskParent(parentTaskId: number | null | undefined, task: TaskUpdateTarget): Promise<void> {
    if (parentTaskId == null) return;
    const current = await prisma.task.findUnique({ where: { id: task.id }, select: { parentTaskId: true } });
    if (current?.parentTaskId === parentTaskId) return;
    try {
        await assertParentTaskOnBoard(prisma, parentTaskId, task.projectId, task.id);
    } catch (error) {
        if (error instanceof ParentTaskNotFoundError) {
            throw new RefusalError({ status: 404, reason: 'not_found', field: 'parent_task_id', message: 'Parent task not found' });
        }
        if (error instanceof ParentTaskCycleError) {
            throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'parent_task_id', message: error.message });
        }
        throw error;
    }
}
