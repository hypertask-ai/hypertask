import { internalServerProblem } from '@/lib/api/problemDetails'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { requireRole } from '@/lib/mcp/agents/scopes'
import { buildFieldError } from '@/lib/mcp/fieldError'
import {
  getPage,
  PageArchivedError,
  restorePageVersion,
} from '@/utils/controllers/pages/pageService'
import {
  canAccessProject,
  isRequestBody,
  parsePositiveInteger,
  resolvePageIdentifierAlias,
} from '@/lib/mcp/operations/pages/helpers'

type RestorePageBody = {
  id?: unknown
  page_id?: unknown
  version_id?: unknown
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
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
    const body = parsedBody as RestorePageBody

    const identifierResult = resolvePageIdentifierAlias(body)
    if ('error' in identifierResult) {
      return NextResponse.json(
        identifierResult.error,
        { status: 400 }
      )
    }
    const { identifier, field: identifierField } = identifierResult

    const versionId = parsePositiveInteger(body.version_id)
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
      const page = await restorePageVersion({
        pageId: existingPage.id,
        versionId,
        userId: ctx.user.id,
        agentId: ctx.agentId, teamScope: ctx.teamScope,
      })

      return NextResponse.json({
        page: {
          publicId: page.publicId,
          id: page.id,
          version: page.version,
        },
      })
    } catch (error) {
      if (error instanceof PageArchivedError) {
        return NextResponse.json({ error: 'page_archived' }, { status: 409 })
      }
      if (error instanceof Error && error.message.includes('not found')) {
        const field = error.message.startsWith('Page version')
          ? 'version_id'
          : identifierField
        return NextResponse.json(
          buildFieldError('not_found', field, error.message),
          { status: 404 }
        )
      }
      throw error
    }
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request)
  }

  })(request)
}
