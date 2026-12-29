import type { ProjectId } from '@/lib/ids'
import { internalServerProblem } from '@/lib/api/problemDetails'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { buildFieldError } from '@/lib/mcp/fieldError'
import {
  findTaskByIdentifier,
  taskIdentifierErrorResponse,
  validateTaskIdentifier,
} from '@/lib/mcp/tasks/resolveTask'
import { listPages } from '@/utils/controllers/pages/pageService'
import { canAccessProject } from '@/lib/mcp/operations/pages/helpers'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { pageFieldError, pagesListOperation } from '@/lib/mcp/registry/pages'

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const searchParams = request.nextUrl.searchParams
    const rawTaskId = searchParams.get('task_id')
    const rawTicketNumber = searchParams.get('ticket_number')
    const rawUniqueIndex = searchParams.get('unique_index')
    const rawProjectId = searchParams.get('project_id')
    const hasTaskIdentifier =
      rawTaskId !== null ||
      rawTicketNumber !== null ||
      rawUniqueIndex !== null
    const hasProjectIdentifier =
      rawProjectId !== null && rawUniqueIndex === null

    if (hasTaskIdentifier && hasProjectIdentifier) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'task_id/ticket_number/unique_index/project_id',
          'Provide either a task identifier or project_id, not both'
        ),
        { status: 400 }
      )
    }

    if (!hasTaskIdentifier && !hasProjectIdentifier) {
      return NextResponse.json(
        buildFieldError(
          'missing_field',
          'task_id/ticket_number/unique_index/project_id',
          'Either task_id, ticket_number, (project_id + unique_index), or project_id is required'
        ),
        { status: 400 }
      )
    }

    const query = readQueryParams(pagesListOperation.restRequest, searchParams)
    const input = pagesListOperation.restRequest.safeParse(query)
    if (!input.success) {
      return NextResponse.json(pageFieldError(input.error, query), { status: 400 })
    }
    const parsedProjectId = parsePositiveInt32(rawProjectId)
    if (!parsedProjectId.ok) {
      return NextResponse.json(
        buildFieldError('invalid_field', 'project_id', parsedProjectId.message),
        { status: 400 }
      )
    }
    const identifier = input.data
    const { project_id: projectId } = identifier

    if (hasTaskIdentifier || projectId === undefined) {
      const validation = validateTaskIdentifier(identifier)
      if (!validation.valid) {
        return NextResponse.json(
          buildFieldError(validation.code, validation.field, validation.error),
          { status: 400 }
        )
      }

      const [taskResult, standaloneEnabledResult] = await Promise.allSettled([
        findTaskByIdentifier(
          ctx.user,
          identifier,
          ctx.agentId, undefined, ctx.teamScope
        ),
        standalonePagesEnabled(ctx.user.id),
      ])
      const task = settledValue(taskResult)
      if (!task || !(await canAccessProject(task.projectId as ProjectId, ctx))) {
        return NextResponse.json(
          buildFieldError(
            'not_found',
            'task_id',
            'Task not found or access denied'
          ),
          { status: 404 }
        )
      }

      const pages = await listPages({ taskId: task.id, userId: ctx.user.id, standalonePagesEnabled: settledValue(standaloneEnabledResult), agentId: ctx.agentId, teamScope: ctx.teamScope })
      return NextResponse.json({ pages })
    }

    const [accessResult, standaloneEnabledResult] = await Promise.allSettled([
      canAccessProject(projectId as ProjectId, ctx),
      standalonePagesEnabled(ctx.user.id),
    ])
    if (!settledValue(accessResult)) {
      return NextResponse.json(
        buildFieldError('not_found', 'project_id', 'Project not found'),
        { status: 404 }
      )
    }

    const pages = await listPages({ projectId, userId: ctx.user.id, standalonePagesEnabled: settledValue(standaloneEnabledResult), agentId: ctx.agentId, teamScope: ctx.teamScope })
    return NextResponse.json({ pages })
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'ticket_number')
    if (identifierResponse) return identifierResponse

    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request)
  }

  })(request)
}
