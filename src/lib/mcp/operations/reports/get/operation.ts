import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import {
  getReport,
  getReportUrl,
  ReportValidationError,
} from '@/utils/controllers/reports/reportService'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { reportsGetOperation } from '@/lib/mcp/registry/reports'

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const query = readQueryParams(reportsGetOperation.restRequest, request.nextUrl.searchParams)
    const parsed = reportsGetOperation.restRequest.safeParse(query)
    if (!parsed.success) return requestFieldError(parsed.error, query)

    const report = await getReport({
      userId: ctx.user.id,
      agentId: ctx.agentId, teamScope: ctx.teamScope,
      projectId: parsed.data.project_id,
      slug: parsed.data.slug,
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
