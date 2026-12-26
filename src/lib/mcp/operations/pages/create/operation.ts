import { IdempotencyAccessError } from "@/lib/mcp/idempotency/idempotencyStore"
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { getFeaturePageWarnings } from '@/lib/mcp/featureCatalog'
import { storedPageContentType } from '@/utils/controllers/pages/standaloneContent'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { requireRole } from '@/lib/mcp/agents/scopes'
import {
  IdempotencyInProgressError,
  normalizeIdempotencyKey,
  withIdempotency,
} from '@/lib/mcp/idempotency/idempotencyStore'
import {
  findTaskByIdentifier,
  taskIdentifierErrorResponse,
  validateTaskIdentifier,
} from '@/lib/mcp/tasks/resolveTask'
import { createPage } from '@/utils/controllers/pages/pageService'
import {
  canAccessProject,
  getPageUrl,
  isRequestBody,
} from '@/lib/mcp/operations/pages/helpers'
import { pageFieldError, pagesCreateOperation } from '@/lib/mcp/registry/pages'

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
    const body = parsedBody

    const identified = pagesCreateOperation.restTask.safeParse(body)
    if (!identified.success) {
      return NextResponse.json(pageFieldError(identified.error, body), { status: 400 })
    }
    const identifier = identified.data
    const validation = validateTaskIdentifier(identifier)
    if (!validation.valid) {
      return NextResponse.json(
        buildFieldError(validation.code, validation.field, validation.error),
        { status: 400 }
      )
    }

    const input = pagesCreateOperation.restRequest.safeParse(body)
    if (!input.success) {
      return NextResponse.json(pageFieldError(input.error, body), { status: 400 })
    }
    const { content, content_type: contentType, title, parent_page_id: parentPageId } = input.data

    const outOfRange = findIdParamOutOfRange({ parent_page_id: parentPageId })
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
        { status: 400 }
      )
    }

    let idempotencyKey: string | null
    try {
      idempotencyKey = normalizeIdempotencyKey(
        request.headers.get('Idempotency-Key')
      )
    } catch (error) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'Idempotency-Key',
          error instanceof Error
            ? error.message
            : 'Invalid Idempotency-Key header'
        ),
        { status: 400 }
      )
    }

    const task = await findTaskByIdentifier(
      ctx.user,
      identifier,
      ctx.agentId, undefined, ctx.teamScope
    )
    if (!task || !(await canAccessProject(task.projectId, ctx))) {
      return NextResponse.json(
        buildFieldError('not_found', 'task_id', 'Task not found or access denied'),
        { status: 404 }
      )
    }

    const response = await withIdempotency(
      'create_page',
      ctx.user.id,
      idempotencyKey,
      body,
      async () => {
        const storedContentType = await storedPageContentType({
          content,
          contentType,
        })
        const page = await createPage({
          taskId: task.id,
          title,
          content,
          contentType: storedContentType,
          parentPageId,
          userId: ctx.user.id,
          agentId: ctx.agentId, teamScope: ctx.teamScope,
        })

        return {
          page: {
            publicId: page.publicId,
            id: page.id,
            title: page.title,
            version: page.version,
            content_type: storedContentType,
            url: getPageUrl(page.publicId),
          },
        }
      },
      ctx.teamScope != null ? ctx.agentId : undefined,
      ctx.teamScope
    )

    const warnings = ctx.agentId
      ? await getFeaturePageWarnings(response.page.title, ctx.user.id).catch(() => [])
      : []

    return NextResponse.json({ ...response, ...(warnings.length ? { warnings } : {}) })
  } catch (error) {
    if (error instanceof IdempotencyAccessError) return NextResponse.json({ error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error, 'ticket_number')
    if (identifierResponse) return identifierResponse
    if (error instanceof IdempotencyInProgressError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }

    if (error instanceof Error && error.message.includes('not found')) {
      const field = error.message.startsWith('Parent page')
        ? 'parent_page_id'
        : 'task_id'
      return NextResponse.json(
        buildFieldError('not_found', field, error.message),
        { status: 404 }
      )
    }

    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
