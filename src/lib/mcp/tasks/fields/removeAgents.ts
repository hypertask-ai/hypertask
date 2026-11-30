import prisma from '@/lib/prisma';
import { boardAgentVisibilityWhere } from '@/lib/agents/visibility';
import { forwardedRefusal } from '@/lib/api/refusal';
import type { TaskUpdateFieldContext, TaskUpdateTarget } from './types';

type AssignedAgentRow = {
    agentId: string | null;
    agent: { id: string; displayName: string | null } | null;
};

type AssignedAgent = { agentId: string; displayName: string };

function assignedAgents(rows: AssignedAgentRow[]): AssignedAgent[] {
    return rows.flatMap((row) => row.agentId && row.agent
        ? [{ agentId: row.agentId, displayName: row.agent.displayName ?? '' }]
        : []);
}

function matchesName(agent: AssignedAgent, ref: string) {
    return agent.displayName.toLowerCase() === ref.toLowerCase();
}

function ambiguousName(ref: string, agents: AssignedAgent[]) {
    return forwardedRefusal(
        400,
        'invalid_field',
        `${agents.length} assigned agents are named "${ref}": ${agents.map((agent) => agent.agentId).join(', ')}. Pass the agent id instead.`,
        'remove_agents',
    );
}

export function resolveAgentIds(refs: string[], agents: AssignedAgent[]): string[] {
    const resolved = new Set<string>();
    for (const ref of refs) {
        const byId = agents.find((agent) => agent.agentId === ref);
        if (byId) {
            resolved.add(byId.agentId);
            continue;
        }
        const byName = agents.filter((agent) => matchesName(agent, ref));
        if (byName.length > 1) throw ambiguousName(ref, byName);
        if (byName.length === 1) resolved.add(byName[0].agentId);
    }
    return [...resolved];
}

async function unassignAgent(context: TaskUpdateFieldContext, taskId: number, agentId: string) {
    const { request, baseUrl } = context;
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
        throw forwardedRefusal(401, 'unauthorized', 'Missing Authorization for agent removal', 'remove_agents');
    }
    const response = await fetch(`${baseUrl}/api/mcp/assignees/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify({ task_id: taskId, agent_id: agentId, intent: 'unassign' }),
    });
    if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        const message = failure.error ?? failure.message ?? `Unassign failed: ${response.status}`;
        throw forwardedRefusal(response.status, 'invalid_field', message, 'remove_agents')
            ?? new Error(message);
    }
    await response.json().catch(() => null);
}

export async function removeTaskAgents(context: TaskUpdateFieldContext, task: TaskUpdateTarget) {
    const { removeAgentRefs, userObj } = context;
    if (!removeAgentRefs?.length) return;

    const rows: AssignedAgentRow[] = await prisma.assignees.findMany({
        where: {
            taskId: task.id,
            agentId: { not: null },
            agent: boardAgentVisibilityWhere(userObj.id),
        },
        select: { agentId: true, agent: { select: { id: true, displayName: true } } },
    });

    for (const agentId of resolveAgentIds(removeAgentRefs, assignedAgents(rows))) {
        await unassignAgent(context, task.id, agentId);
    }
}
