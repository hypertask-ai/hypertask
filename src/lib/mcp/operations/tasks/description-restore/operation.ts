import type { AgentId, ProjectId, UserId } from '@/lib/ids'
import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { validateProjectAccess } from '@/lib/mcp/tasks/services'
import { resolveTaskIdOnly, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import upsertTaskDescription from '@/utils/controllers/description/common-description-create'
import { AgentMutationLeaseConflictError } from '@/lib/mcp/tasks/agentMutationFence'

type Body = {
  task_id?: unknown
  version_id?: unknown
  ticket_number?: unknown
  unique_index?: unknown
  project_id?: unknown
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    let body: Body
    try {
      body = (await request.json()) as Body
    } catch {
      return NextResponse.json(
        buildFieldError('invalid_field', 'body', 'Request body must be valid JSON'),
        { status: 400 }
      )
    }

    const taskId = await resolveTaskIdOnly({
      task_id: positiveInt(body.task_id),
      ticket_number: typeof body.ticket_number === 'string' ? body.ticket_number : null,
      unique_index: positiveInt(body.unique_index),
      project_id: positiveInt(body.project_id),
    })
    const versionId = positiveInt(body.version_id)
    if (taskId === null) {
      const gaveSome =
        body.task_id !== undefined ||
        body.ticket_number !== undefined ||
        body.unique_index !== undefined
      return NextResponse.json(
        buildFieldError(
          gaveSome ? 'invalid_field' : 'missing_field',
          'task_id',
          'Provide task_id, ticket_number, or project_id + unique_index'
        ),
        { status: 400 }
      )
    }
    if (versionId === null) {
      return NextResponse.json(
        buildFieldError(
          body.version_id === undefined ? 'missing_field' : 'invalid_field',
          'version_id',
          'version_id must be a positive integer'
        ),
        { status: 400 }
      )
    }

    const outOfRange = findIdParamOutOfRange({ version_id: versionId })
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
        { status: 400 }
      )
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { projectId: true },
    })
    if (!task) {
      return NextResponse.json(
        buildFieldError('not_found', 'task_id', 'Task not found'),
        { status: 404 }
      )
    }

    const [accessResult, snapshotResult] = await Promise.allSettled([
      (async () =>
        validateProjectAccess(task.projectId as ProjectId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope))(),
      (async () =>
        prisma.docVersion.findFirst({
          where: { id: versionId, entityType: 'task_description', entityId: taskId },
          select: { contentHtml: true, version: true },
        }))(),
    ])
    if (accessResult.status === 'rejected') throw accessResult.reason
    if (accessResult.value.error) {
      return NextResponse.json(
        buildFieldError('not_found', 'task_id', 'Task not found'),
        { status: 404 }
      )
    }
    if (snapshotResult.status === 'rejected') throw snapshotResult.reason
    const snapshot = snapshotResult.value
    if (!snapshot) {
      return NextResponse.json(
        buildFieldError('not_found', 'version_id', 'Version not found for this task'),
        { status: 404 }
      )
    }

    await upsertTaskDescription({
      taskId,
      creatorId: ctx.user.id,
      content: snapshot.contentHtml,
      agentId: ctx.agentId, teamScope: ctx.teamScope,
      actingUserId: ctx.user.id,
    })

    return NextResponse.json({ ok: true, restored_from_version: snapshot.version })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    if (error instanceof AgentMutationLeaseConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
