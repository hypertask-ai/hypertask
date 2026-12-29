import type { ProjectId } from '@/lib/ids'
import { internalServerProblem } from '@/lib/api/problemDetails'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { htmlToMarkdownWithTables } from '@/utils/controllers/pages/htmlToMarkdown'
import { decodeHtmlCanvas } from '@/utils/controllers/pages/htmlCanvas'
import { getPage } from '@/utils/controllers/pages/pageService'
import {
  canAccessProject,
  resolvePageIdentifierAlias,
} from '@/lib/mcp/operations/pages/helpers'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { pageFieldError, pagesGetOperation } from '@/lib/mcp/registry/pages'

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
    const identifierResult = resolvePageIdentifierAlias(searchParams)
    if ('error' in identifierResult) {
      return NextResponse.json(
        identifierResult.error,
        { status: 400 }
      )
    }
    const { identifier, field: identifierField } = identifierResult

    const query = readQueryParams(pagesGetOperation.restRequest, searchParams)
    const input = pagesGetOperation.restRequest.safeParse(query)
    if (!input.success) {
      return NextResponse.json(pageFieldError(input.error, query), { status: 400 })
    }
    const { format } = input.data

    const page = await getPage({ ...identifier, userId: ctx.user.id, standalonePagesEnabled: await standalonePagesEnabled(ctx.user.id), agentId: ctx.agentId, teamScope: ctx.teamScope })
    if (!page || !(await canAccessProject(page.projectId as ProjectId, ctx))) {
      return NextResponse.json(
        buildFieldError('not_found', identifierField, 'Page not found'),
        { status: 404 }
      )
    }

    const canvas = decodeHtmlCanvas(page.contentHtml)
    const content = canvas != null
      ? canvas
      : format === 'html'
        ? page.contentHtml
        : htmlToMarkdownWithTables(page.contentHtml)
    const responseFormat = canvas != null ? 'html_canvas' : format

    return NextResponse.json({
      page: {
        publicId: page.publicId,
        id: page.id,
        title: page.title,
        version: page.version,
        content,
        content_type: responseFormat,
        taskId: page.taskId,
        task: page.task ? {
          id: page.task.id,
          ticketNumber: page.task.ticketNumber,
          title: page.task.title,
          projectId: page.task.projectId,
          uniqueIndex: page.task.uniqueIndex,
        } : null,
        linkedTasks: page.linkedTasks,
        subPages: page.subPages,
        updatedAt: page.updatedAt,
      },
    })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request)
  }

  })(request)
}
