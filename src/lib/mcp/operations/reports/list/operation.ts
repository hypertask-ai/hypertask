import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import {
  getReportUrl,
  listReports,
} from '@/utils/controllers/reports/reportService'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { reportsListOperation } from '@/lib/mcp/registry/reports'

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const query = readQueryParams(reportsListOperation.restRequest, request.nextUrl.searchParams)
    const parsed = reportsListOperation.restRequest.safeParse(query)
    if (!parsed.success) return requestFieldError(parsed.error, query)

    const reports = await listReports({
      userId: ctx.user.id,
      agentId: ctx.agentId, teamScope: ctx.teamScope,
      projectId: parsed.data.project_id,
    })
    if (!reports) {
      return NextResponse.json(
        buildFieldError('not_found', 'project_id', 'Project not found or access denied'),
        { status: 404 }
      )
    }

    return NextResponse.json({
      success: true,
      reports: reports.map((report) => ({
        id: report.id,
        project_id: report.projectId,
        slug: report.slug,
        title: report.title,
        description: report.description,
        created_at: report.createdAt,
        updated_at: report.updatedAt,
        url: getReportUrl(report.projectId, report.slug),
      })),
    })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
