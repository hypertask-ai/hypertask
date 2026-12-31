import type { TaskId } from '@/lib/ids';
import { everyTaskFailed, failedTaskUpdate, type FailedTaskUpdate } from './failures';
import { assertTaskParent } from './parent';
import { assertTaskSection } from './section';
import type { TaskUpdateFieldContext, TaskUpdateTarget, UpdateTaskBody } from './types';

export async function previewTaskUpdates(context: TaskUpdateFieldContext, tasks: TaskUpdateTarget[], request: UpdateTaskBody) {
    const outcomes = await Promise.all(tasks.map(async (task): Promise<{ taskId?: TaskId; failure?: FailedTaskUpdate }> => {
        try {
            await assertTaskParent(context.requestBody.parent_task_id, task);
            await assertTaskSection(context, task);
            return { taskId: task.id };
        } catch (error) {
            return { failure: failedTaskUpdate(error, task) };
        }
    }));
    const task_ids = outcomes.flatMap(({ taskId }) => taskId === undefined ? [] : [taskId]);
    const failed_tasks = outcomes.flatMap(({ failure }) => failure ? [failure] : []);
    if (task_ids.length === 0) throw everyTaskFailed(failed_tasks);
    return {
        success: true as const, dry_run: true as const, valid: true as const, would: { task_ids, request },
        ...(failed_tasks.length ? { failed_tasks } : {}),
    };
}
