import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import {
  getReportUrl,
  ReportValidationError,
  updateReport,
} from '@/utils/controllers/reports/reportService'
import { isRequestBody } from '@/lib/mcp/operations/pages/helpers'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { reportsUpdateOperation } from '@/lib/mcp/registry/reports'

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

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
    const parsed = reportsUpdateOperation.restRequest.safeParse(parsedBody)
    if (!parsed.success) return requestFieldError(parsed.error, parsedBody)

    const report = await updateReport({
      userId: ctx.user.id,
      agentId: ctx.agentId, teamScope: ctx.teamScope,
      projectId: parsed.data.project_id,
      slug: parsed.data.slug,
      title: parsed.data.title,
      description: parsed.data.description,
      bodyHtml: parsed.data.body_html,
    })

    if (!report) {
      return NextResponse.json(
        buildFieldError('not_found', 'slug', 'Report not found or access denied'),
        { status: 404 }
      )
    }

    return NextResponse.json({
      success: true,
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
    })
  } catch (error) {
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
