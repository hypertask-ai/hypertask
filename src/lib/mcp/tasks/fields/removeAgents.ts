import type { ProjectId, UserId } from '@/lib/ids';
import prisma from '@/lib/prisma';
import { agentIdSchema, userIdSchema, type AgentId } from '@/lib/identity';
import { boardAgentVisibilityWhere } from '@/lib/agents/visibility';
import { forwardedRefusal } from '@/lib/api/refusal';
import { removeMatchingAssignees } from '@/utils/controllers/assignees/assign';
import { resolveLabelIds } from '@/lib/mcp/tasks/services';
import { updateTaskSection } from './section';
import { assertParentTaskOnBoard, ParentTaskNotFoundError } from '@/utils/controllers/tasks/parentTaskAccess';
import type { IUser } from '@/models/model';
import { taskBaseUri } from '@/utils';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

export async function resolveRemovalAgentIds(context: TaskUpdateFieldContext, task: TaskUpdateTarget): Promise<AgentId[]> {
    const { removeAgentRefs, userObj, requestBody, sectionInfo } = context;
    if (!removeAgentRefs?.length) return [];
    if (requestBody.parent_task_id != null) {
        try {
            await assertParentTaskOnBoard(prisma, requestBody.parent_task_id, task.projectId);
        } catch (error) {
            if (error instanceof ParentTaskNotFoundError) throw forwardedRefusal(404, 'not_found', 'Parent task not found', 'parent_task_id');
            throw error;
        }
    }
    if (requestBody.sectionId && sectionInfo?.projectId !== task.projectId) {
        await updateTaskSection(context, task);
    }
    await resolveLabelIds(task.projectId as ProjectId, [
        ...(requestBody.labels ?? []), ...(requestBody.add_labels ?? []),
        ...(requestBody.remove_labels ?? []), ...(requestBody.skip_if_labels_present ?? []),
    ]);
    const rows = await prisma.assignees.findMany({
        relationLoadStrategy: 'join',
        where: { taskId: task.id, agentId: { not: null }, agent: boardAgentVisibilityWhere(userObj.id as UserId) },
        select: { agentId: true, agent: { select: { displayName: true } } },
    });
    const agents = rows.flatMap((row) => row.agentId && row.agent
        ? [{ agentId: agentIdSchema.parse(row.agentId), displayName: row.agent.displayName ?? '' }] : []);
    const resolved = new Set<AgentId>();
    for (const ref of removeAgentRefs) {
        const byId = agents.find((agent) => agent.agentId === ref);
        const byName = agents.filter((agent) => agent.displayName.toLowerCase() === ref.toLowerCase());
        if (!byId && byName.length > 1) {
            throw forwardedRefusal(400, 'invalid_field',
                `${byName.length} assigned agents are named "${ref}": ${byName.map((agent) => agent.agentId).join(', ')}. Pass the agent id instead.`,
                'remove_agents');
        }
        const match = byId ?? byName[0];
        if (match) resolved.add(match.agentId);
    }
    return [...resolved];
}

export async function removeTaskAgents(context: TaskUpdateFieldContext, task: TaskUpdateTarget, agentIds: AgentId[]) {
    const { userObj, ctx } = context;
    if (!agentIds.length) return;
    const currentTask = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    const currentUser: IUser = {
        ...userObj, displayName: userObj.displayName ?? undefined, photoURL: userObj.photoURL ?? undefined,
        uid: '', stripe_customer_id: '', joinedAt: new Date(), UserSettingId: '', UserSetting: {} as IUser['UserSetting'],
    };
    const result = await removeMatchingAssignees({
        taskId: task.id, task: currentTask, currentUser, userId: userIdSchema.parse(userObj.id),
        agentAssignerId: ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId), teamScope: ctx.teamScope,
        target: { kind: 'agents', agentIds }, devices: [], afterAppDomain: `${taskBaseUri}project-${task.projectId}/${currentTask.uniqueIndex}`, assigneeIntent: 'Unassigned',
        expectedProjectId: task.projectId, expectedSectionId: task.sectionId,
        allowHumanOverride: !ctx.agentId,
    });
    if (result.outcome === 'stale-task') {
        throw forwardedRefusal(409, 'invalid_field', 'Task changed before agent removal', 'remove_agents');
    }
}
