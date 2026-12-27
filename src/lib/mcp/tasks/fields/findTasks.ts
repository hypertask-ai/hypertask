import type { AgentId } from '@/lib/ids';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { findIdParamOutOfRange } from '@/lib/mcp/listParams';
import { findTaskByIdentifier, TaskIdentifierOutOfRangeError } from '@/lib/mcp/tasks/resolveTask';
import prisma from '@/lib/prisma';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';

export async function findTasksByIdentifier(
    user: { id: number },
    options: {
        task_id?: number | number[] | null
        ticket_number?: string | string[] | null
        unique_index?: number | null
        project_id?: number | null
    },
    agentId?: AgentId | string | null,
    teamScope?: AgentTokenTeamScope | null,
) {
    const { task_id, ticket_number, unique_index, project_id } = options

    const outOfRange = findIdParamOutOfRange({ task_id, unique_index, project_id })
    if (outOfRange) throw new TaskIdentifierOutOfRangeError(outOfRange)

    const orConditions: any[] = []

    if (task_id) {
        const taskIds = Array.isArray(task_id) ? task_id : [task_id]
        const validTaskIds = taskIds.filter(id => id && !isNaN(Number(id))).map(id => Number(id))
        if (findIdParamOutOfRange({ task_id: validTaskIds })) throw new TaskIdentifierOutOfRangeError('task_id')
        if (validTaskIds.length > 0) {
            orConditions.push({ id: { in: validTaskIds } })
        }
    }

    if (ticket_number) {
        const ticketNumbers = Array.isArray(ticket_number) ? ticket_number : [ticket_number]
        const validTicketNumbers = ticketNumbers.filter(t => t && typeof t === 'string' && t.length > 0)
        if (validTicketNumbers.length > 0) {
            const ticketCondition: any = { ticketNumber: { in: validTicketNumbers } }
            if (project_id) {
                ticketCondition.projectId = project_id
            }
            orConditions.push(ticketCondition)
        }
    }

    if (unique_index !== null && unique_index !== undefined && project_id !== null && project_id !== undefined) {
        orConditions.push({
            projectId: project_id,
            uniqueIndex: unique_index,
            status: { not: 'Deleted' }
        })
    }

    if (orConditions.length === 0) {
        return []
    }

    const tasks = await prisma.task.findMany({
        where: {
            OR: orConditions,
            project: getProjectWhere(user.id, agentId, teamScope)
        },
        select: { id: true, sectionId: true, projectId: true, status: true, ticketNumber: true }
    })
    const missing = (ticket_number ? (Array.isArray(ticket_number) ? ticket_number : [ticket_number]) : [])
        .filter((t): t is string => typeof t === 'string' && t.length > 0 && !tasks.some((r) => r.ticketNumber?.toLowerCase() === t.toLowerCase()))
    const aliasTargets = [...missing.map((key) => ({ ticket_number: key, project_id: project_id ?? null })), ...(unique_index != null && project_id != null && !tasks.length ? [{ unique_index, project_id }] : [])]
    if (aliasTargets.length && typeof findTaskByIdentifier === 'function') {
        const resolved = await Promise.all(aliasTargets.map((target) => findTaskByIdentifier(user, target, agentId, undefined, teamScope)))
        const aliasIds = [...new Set(resolved.flatMap((m) => (m && !tasks.some((t) => t.id === m.id) ? [m.id] : [])))]
        if (aliasIds.length) tasks.push(...await prisma.task.findMany({ where: { id: { in: aliasIds }, status: { not: 'Deleted' }, project: getProjectWhere(user.id, agentId, teamScope) }, select: { id: true, sectionId: true, projectId: true, status: true, ticketNumber: true } }))
    }

    return tasks.map(({ id, sectionId, projectId, status }) => ({ id, sectionId, projectId, status }))
}
