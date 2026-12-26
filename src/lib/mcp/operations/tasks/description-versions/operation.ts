import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { validateProjectAccess } from '@/lib/mcp/tasks/services'
import { resolveTaskIdOnly, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { htmlToMarkdown } from '@/utils/controllers/pages/htmlToMarkdown'

function startQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    const promise = run()
    promise.catch((queryError: unknown) => {
      console.warn("[descriptionVersions] Version query failed", queryError instanceof Error ? queryError.message : String(queryError))
    })
    return promise
  } catch (error) {
    const rejected = Promise.reject(error)
    rejected.catch((startError: unknown) => {
      console.warn("[descriptionVersions] Version query failed to start", startError instanceof Error ? startError.message : String(startError))
    })
    return rejected
  }
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const params = request.nextUrl.searchParams
    const raw = params.get('task_id')
    const rawIndex = params.get('unique_index')
    const rawProject = params.get('project_id')
    const taskId = await resolveTaskIdOnly({
      task_id: raw && /^\d+$/.test(raw) ? Number(raw) : null,
      ticket_number: params.get('ticket_number'),
      unique_index: rawIndex && /^\d+$/.test(rawIndex) ? Number(rawIndex) : null,
      project_id: rawProject && /^\d+$/.test(rawProject) ? Number(rawProject) : null,
    })
    if (taskId === null || taskId <= 0) {
      return NextResponse.json(
        buildFieldError(
          raw || params.get('ticket_number') || rawIndex ? 'invalid_field' : 'missing_field',
          'task_id',
          'Provide task_id, ticket_number, or project_id + unique_index'
        ),
        { status: 400 }
      )
    }

    const versionsPromise = prisma.docVersion?.findMany ? startQuery(() => prisma.docVersion.findMany({
      where: { entityType: 'task_description', entityId: taskId },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        version: true,
        contentHtml: true,
        authorId: true,
        agentId: true,
        note: true,
        createdAt: true,
      },
    })) : null
    const task = await prisma.task.findUnique({
      where: { id: taskId, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { projectId: true },
    })
    if (!task || (await validateProjectAccess(task.projectId, ctx.user.id, ctx.agentId, ctx.teamScope)).error) {
      return NextResponse.json(
        buildFieldError('not_found', 'task_id', 'Task not found'),
        { status: 404 }
      )
    }

    const versions = versionsPromise ? await versionsPromise : await prisma.docVersion.findMany({
      where: { entityType: 'task_description', entityId: taskId },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        version: true,
        contentHtml: true,
        authorId: true,
        agentId: true,
        note: true,
        createdAt: true,
      },
    })

    return NextResponse.json({
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        content: htmlToMarkdown(v.contentHtml),
        author_id: v.authorId,
        agent_id: v.agentId,
        note: v.note,
        created_at: v.createdAt,
      })),
    })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
