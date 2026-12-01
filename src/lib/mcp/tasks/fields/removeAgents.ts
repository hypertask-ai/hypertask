import prisma from '@/lib/prisma';
import { boardAgentVisibilityWhere } from '@/lib/agents/visibility';
import { forwardedRefusal } from '@/lib/api/refusal';
import { removeMatchingAssignees } from '@/utils/controllers/assignees/assign';
import type { IUser } from '@/models/model';
import { taskBaseUri } from '@/utils';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

type AssignedAgent = { agentId: string; displayName: string };

export function resolveAgentIds(refs: string[], agents: AssignedAgent[]): string[] {
    const resolved = new Set<string>();
    for (const ref of refs) {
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

export async function resolveRemovalAgentIds(context: TaskUpdateFieldContext, task: TaskUpdateTarget): Promise<string[]> {
    const { removeAgentRefs, userObj } = context;
    if (!removeAgentRefs?.length) return [];
    const rows = await prisma.assignees.findMany({
        where: { taskId: task.id, agentId: { not: null }, agent: boardAgentVisibilityWhere(userObj.id) },
        select: { agentId: true, agent: { select: { displayName: true } } },
    });
    return resolveAgentIds(removeAgentRefs, rows.flatMap((row) => row.agentId && row.agent
        ? [{ agentId: row.agentId, displayName: row.agent.displayName ?? '' }] : []));
}

export async function removeTaskAgents(context: TaskUpdateFieldContext, task: TaskUpdateTarget, agentIds: string[]) {
    const { userObj, ctx } = context;
    if (!agentIds.length) return;
    const currentTask = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    const currentUser: IUser = {
        ...userObj, displayName: userObj.displayName ?? undefined, photoURL: userObj.photoURL ?? undefined,
        uid: '', stripe_customer_id: '', joinedAt: new Date(), UserSettingId: '', UserSetting: {} as IUser['UserSetting'],
    };
    const result = await removeMatchingAssignees({
        taskId: task.id, task: currentTask, currentUser, userId: userObj.id,
        agentAssignerId: ctx.agentId ?? undefined, teamScope: ctx.teamScope,
        agentIds, assigns: [], devices: [], afterAppDomain: `${taskBaseUri}project-${task.projectId}/${currentTask.uniqueIndex}`, assigneeIntent: 'Unassigned',
        expectedProjectId: task.projectId, expectedSectionId: task.sectionId,
        allowHumanOverride: !ctx.agentId,
    });
    if (result.outcome === 'stale-task') {
        throw forwardedRefusal(409, 'invalid_field', 'Task changed before agent removal', 'remove_agents');
    }
}
