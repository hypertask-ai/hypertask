import type { AgentId, TaskId, UserId } from '@/lib/ids';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function updateTaskPullRequest(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { parsedPullRequest, clearPullRequest, linkPullRequest, unlinkPullRequest, user, ctx } = context;
    if (clearPullRequest) {
        await unlinkPullRequest({
            taskId: task.id as TaskId,
            userId: user.id as UserId,
            agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope,
        });
        return;
    }
    if (parsedPullRequest) {
        await linkPullRequest({
            taskId: task.id as TaskId,
            userId: user.id as UserId,
            agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope,
            url: parsedPullRequest.url,
        });
    }
}
