import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { requireRole } from '@/lib/mcp/agents/scopes'
import { htmlToMarkdown } from '@/utils/controllers/pages/htmlToMarkdown'
import { storedPageContentType } from '@/utils/controllers/pages/standaloneContent'
import {
  getPage,
  PageArchivedError,
  PageConflictError,
  type PageContentType,
  updatePage,
} from '@/utils/controllers/pages/pageService'
import {
  canAccessProject,
  getPageUrl,
  isRequestBody,
  resolvePageIdentifierAlias,
} from '@/lib/mcp/operations/pages/helpers'
import { pageFieldError, pagesUpdateOperation } from '@/lib/mcp/registry/pages'

type UpdatePageBody = {
  id?: unknown
  page_id?: unknown
  content?: unknown
  content_type?: unknown
  mode?: unknown
  if_version?: unknown
  note?: unknown
  title?: unknown
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  let identifierField: 'id' | 'page_id' = 'id'

  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (ctx.agentId) {
      const scopeError = await requireRole(ctx, 'write')
      if (scopeError) return scopeError
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    let parsedBody: unknown
    try {
      parsedBody = await request.json()
    } catch {
      return NextResponse.json(
        buildFieldError('invalid_field', 'body', 'Request body must be valid JSON'),
        { status: 400 }
      )
    }
    if (!isRequestBody(parsedBody)) {
      return NextResponse.json(
        buildFieldError('invalid_field', 'body', 'Request body must be a JSON object'),
        { status: 400 }
      )
    }
    const body = parsedBody as UpdatePageBody

    const identifierResult = resolvePageIdentifierAlias(body)
    if ('error' in identifierResult) {
      return NextResponse.json(
        identifierResult.error,
        { status: 400 }
      )
    }
    const { identifier } = identifierResult
    identifierField = identifierResult.field

    const hasTitle = body.title !== undefined
    const hasContent = body.content !== undefined

    if (!hasTitle && !hasContent) {
      return NextResponse.json(
        buildFieldError('missing_field', 'title', 'title or content must be provided'),
        { status: 400 }
      )
    }

    const fields = hasContent ? body : { ...body, content_type: undefined, mode: undefined }
    const input = pagesUpdateOperation.restRequest.safeParse(fields)
    if (!input.success) {
      return NextResponse.json(pageFieldError(input.error, fields), { status: 400 })
    }
    const { title, content, content_type: contentType, mode, if_version: ifVersion, note } = input.data

    const existingPage = await getPage({ ...identifier, userId: ctx.user.id, standalonePagesEnabled: await standalonePagesEnabled(ctx.user.id), agentId: ctx.agentId, teamScope: ctx.teamScope })
    if (
      !existingPage ||
      !(await canAccessProject(existingPage.projectId, ctx))
    ) {
      return NextResponse.json(
        buildFieldError('not_found', identifierField, 'Page not found'),
        { status: 404 }
      )
    }

    try {
      const page = await updatePage({
        id: existingPage.id,
        title,
        content,
        contentType: content !== undefined
          ? await storedPageContentType({
              content,
              contentType: contentType as PageContentType,
            })
          : undefined,
        mode,
        ifVersion,
        note,
        userId: ctx.user.id,
        agentId: ctx.agentId, teamScope: ctx.teamScope,
      })

      return NextResponse.json({
        page: {
          publicId: page.publicId,
          id: page.id,
          title: page.title,
          version: page.version,
          url: getPageUrl(page.publicId),
        },
      })
    } catch (error) {
      if (error instanceof PageConflictError) {
        return NextResponse.json(
          {
            error: 'version_conflict',
            current_version: error.currentVersion,
            current_content: htmlToMarkdown(error.currentContent.html),
          },
          { status: 409 }
        )
      }
      if (error instanceof PageArchivedError) {
        return NextResponse.json({ error: 'page_archived' }, { status: 409 })
      }
      throw error
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('not found')) {
      return NextResponse.json(
        buildFieldError('not_found', identifierField, 'Page not found'),
        { status: 404 }
      )
    }

    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
