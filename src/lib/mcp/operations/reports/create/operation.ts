import { RefusalError, refusalOf, refusalResponse } from '@/lib/api/refusal'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { IdempotencyAccessError } from "@/lib/mcp/idempotency/idempotencyStore"
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import {
  IdempotencyInProgressError,
  normalizeIdempotencyKey,
  withIdempotency,
} from '@/lib/mcp/idempotency/idempotencyStore'
import {
  createReport,
  getReportUrl,
  ReportValidationError,
} from '@/utils/controllers/reports/reportService'
import { isRequestBody } from '@/lib/mcp/operations/pages/helpers'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { reportsCreateOperation } from '@/lib/mcp/registry/reports'

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const ctx = await validateMcpAuth(request)
  if (!ctx) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const roleRefusal = await requireAgentWriteRole(ctx)
  if (roleRefusal) return roleRefusal

  try {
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
    const parsed = reportsCreateOperation.restRequest.safeParse(parsedBody)
    if (!parsed.success) return requestFieldError(parsed.error, parsedBody)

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

    const response = await withIdempotency(
      'create_report',
      ctx.user.id,
      idempotencyKey,
      parsedBody,
      async () => {
        const report = await createReport({
          userId: ctx.user.id,
          agentId: ctx.agentId, teamScope: ctx.teamScope,
          projectId: parsed.data.project_id,
          slug: parsed.data.slug,
          title: parsed.data.title,
          description: parsed.data.description,
          bodyHtml: parsed.data.body_html,
        })

        if (!report) {
          throw new RefusalError({ status: 404, reason: 'not_found', field: 'project_id', message: 'Project not found or access denied' })
        }

        return {
          success: true as const,
          report: {
            id: report.id,
            project_id: report.projectId,
            slug: report.slug,
            title: report.title,
            description: report.description,
            body_html: report.bodyHtml,
            created_at: report.createdAt,
            updated_at: report.updatedAt,
            url: getReportUrl(report.projectId, report.slug),
          },
        }
      },
      ctx.teamScope != null ? ctx.agentId : undefined,
      ctx.teamScope
    )

    return NextResponse.json(response)
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    if (error instanceof IdempotencyAccessError) return NextResponse.json({ error: error.message }, { status: 404 })
    if (error instanceof IdempotencyInProgressError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }

    if (error instanceof ReportValidationError) {
      return NextResponse.json(
        buildFieldError('invalid_field', error.field, error.message),
        { status: 400 }
      )
    }

    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
