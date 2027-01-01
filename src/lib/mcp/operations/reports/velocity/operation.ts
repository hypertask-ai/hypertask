import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { reportsVelocityOperation } from '@/lib/mcp/registry/reports'
import { loadVelocityReport } from '@/utils/controllers/reports/velocityReport'

export const GET = wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const query = readQueryParams(reportsVelocityOperation.restRequest, request.nextUrl.searchParams)
    const parsed = reportsVelocityOperation.restRequest.safeParse(query)
    if (!parsed.success) return requestFieldError(parsed.error, query)
    const parsedProjectId = parsePositiveInt32(request.nextUrl.searchParams.get('project_id'))
    if (!parsedProjectId.ok) {
      return NextResponse.json(
        buildFieldError('invalid_field', 'project_id', parsedProjectId.message),
        { status: 400 }
      )
    }

    const report = await loadVelocityReport({
      projectId: parsed.data.project_id,
      userId: ctx.user.id,
      actingUserId: ctx.user.id,
      actingAgentId: ctx.agentId,
      teamScope: ctx.teamScope,
      rangeKey: parsed.data.range ?? null,
    })

    if (!report) {
      return NextResponse.json(
        buildFieldError('not_found', 'project_id', 'Board not found or access denied'),
        { status: 404 }
      )
    }

    return NextResponse.json({ success: true, report })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { error: 'Unable to load the board report' },
      { status: 500 }
    )
  }
})
