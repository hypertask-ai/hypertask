import { refusalOf, refusalResponse, ServerError } from '@/lib/api/refusal'
import { NextRequest, NextResponse } from 'next/server'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { readTaskWriteBody } from '@/lib/mcp/registry/task-write-body'
import {
  validateMcpRouteAuth,
  checkMcpRouteRateLimit,
  mcpRouteUnauthorizedResponse,
  withMcpRouteMutationLease,
} from '@/lib/mcp/routeWrapper'
import type { AgentId, TaskId, UserId } from '@/lib/ids'
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { archiveTaskAsSession, trashTaskAsSession } from '@/lib/mcp/tasks/internalTaskWrite'
import prisma from '@/lib/prisma'

type PutAwayKind = 'archive' | 'delete'

type PutAwayBody = {
  id?: unknown
  task_id?: unknown
  ticket_number?: unknown
  unique_index?: unknown
  project_id?: unknown
}

const ACCEPTED_FIELDS: readonly (keyof PutAwayBody)[] = ['task_id', 'id', 'ticket_number', 'unique_index', 'project_id']

const WRITES = {
  archive: archiveTaskAsSession,
  delete: trashTaskAsSession,
} as const

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

export async function putAwayTask(request: NextRequest, kind: PutAwayKind) {
  try {
    const rateLimited = await checkMcpRouteRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpRouteAuth(request)
    if (!ctx) return await mcpRouteUnauthorizedResponse(request)
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    const parsed = await readJsonBody<PutAwayBody>(request)
    if (!parsed.ok) return parsed.response
    const read = readTaskWriteBody(parsed.body, ACCEPTED_FIELDS, {})
    if (!read.ok) return NextResponse.json(read.refused, { status: 400 })
    const { body } = read

    const taskId = positiveInteger(body.task_id ?? body.id)
    const uniqueIndex = positiveInteger(body.unique_index)
    const projectId = positiveInteger(body.project_id)
    const ticketNumber = typeof body.ticket_number === 'string' && body.ticket_number.trim() ? body.ticket_number.trim() : undefined
    const supplied = [taskId, ticketNumber, uniqueIndex].filter((value) => value !== undefined)
    if (supplied.length !== 1 || (uniqueIndex !== undefined && projectId === undefined)) {
      return NextResponse.json(
        buildFieldError('invalid_field', 'task_id', 'Provide exactly one of task_id, ticket_number, or (project_id + unique_index)'),
        { status: 400 },
      )
    }
    const outOfRange = findIdParamOutOfRange({ task_id: taskId, unique_index: uniqueIndex, project_id: projectId })
    if (outOfRange) {
      return NextResponse.json(buildFieldError('invalid_field', outOfRange, idOutOfRangeMessage(outOfRange)), { status: 400 })
    }

    const task = await findTaskByIdentifier(
      ctx.user,
      { task_id: taskId, ticket_number: ticketNumber, unique_index: uniqueIndex, project_id: projectId },
      ctx.agentId,
      undefined,
      ctx.teamScope,
    )
    if (!task) {
      return NextResponse.json({ success: false, error: 'Task not found or access denied' }, { status: 404 })
    }

    const write = await withMcpRouteMutationLease(
      prisma,
      { agentId: ctx.agentId as AgentId | null, userId: ctx.user.id as UserId },
      () => WRITES[kind](ctx, task.id as TaskId),
    )
    if (!write.ok) {
      const message = (write.data as { message?: unknown; error?: unknown } | null)
      const text = typeof message?.message === 'string' ? message.message : typeof message?.error === 'string' ? message.error : `Task ${kind} failed`
      if (write.status >= 500) {
        reportMcpOperationCrash(request, new ServerError(text))
        return NextResponse.json({ success: false, error: `Task ${kind} failed` }, { status: 502 })
      }
      return NextResponse.json({ success: false, error: text }, { status: write.status })
    }

    const stored = await prisma.task.findUnique({
      where: { id: task.id },
      select: { id: true, ticketNumber: true, projectId: true, status: true, archivedAt: true, permanentlyDeleteAt: true },
    })
    return NextResponse.json({ success: true, task: stored }, { status: 200 })
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }
}
