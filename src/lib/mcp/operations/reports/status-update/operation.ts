import type { ProjectId, UserId } from "@/lib/ids";
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { isRequestBody } from '@/lib/mcp/operations/pages/helpers'
import { requestFieldError } from '@/lib/mcp/operations/reports/requestFieldError'
import { reportsStatusUpdateOperation } from '@/lib/mcp/registry/reports'
import {
  generateStatusUpdateReport,
  StatusUpdateBoardNotFoundError,
  StatusUpdateGenerationError,
  StatusUpdatesDisabledError,
} from '@/utils/controllers/reports/statusUpdate'

export const POST = wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const requestBody: unknown = await request.json().catch((error: unknown) => {
      console.warn('[mcp/reports/status-update] Could not parse the request', error instanceof Error ? error.name : 'unknown')
      return null
    })
    const body = isRequestBody(requestBody) ? requestBody : {}
    const parsed = reportsStatusUpdateOperation.restRequest.safeParse({ ...body, project_id: body.project_id ?? undefined })
    if (!parsed.success) return requestFieldError(parsed.error, { project_id: body.project_id ?? undefined })

    const statusUpdate = await generateStatusUpdateReport({
      projectId: parsed.data.project_id as ProjectId,
      userId: ctx.user.id as UserId,
      actingAgentId: ctx.agentId,
      teamScope: ctx.teamScope,
      range: parsed.data.range,
    })

    return NextResponse.json({
      success: true,
      url: statusUpdate.url,
      headline: statusUpdate.headline,
      title: statusUpdate.title,
    })
  } catch (error) {
    if (error instanceof StatusUpdateBoardNotFoundError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    }
    if (error instanceof StatusUpdatesDisabledError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 })
    }
    if (error instanceof StatusUpdateGenerationError) {
      reportMcpOperationCrash(request, error.cause ?? error)
      return NextResponse.json({ success: false, error: error.message }, { status: 502 })
    }
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Could not generate the status update' },
      { status: 500 }
    )
  }
})
