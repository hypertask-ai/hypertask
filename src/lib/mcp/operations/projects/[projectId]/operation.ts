import type { ProjectId, UserId } from '@/lib/ids'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { parseInt32Id } from '@/lib/mcp/parseInt32Id'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/mcp/agents/scopes'

import { loadSessionUserRecord } from '@/lib/auth/sessionUserRecord'
import updateProject from '@/utils/controllers/projects/update'
import { broadcastBoardChange } from '@/lib/realtime/server'

export async function PATCH(
  request: NextRequest,
  props: { params: Promise<{ projectId: `${ProjectId}` | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: 'Invalid or expired token' },
        { status: 401 }
      )
    }

    if (ctx.agentId) {
      const roleError = await requireRole(ctx, 'write')
      if (roleError) return roleError
    }

    const projectId = parseInt32Id((await props.params).projectId)
    if (projectId === null) {
      return NextResponse.json(buildFieldError('invalid_field', 'project_id', 'project_id must be a positive integer'), { status: 400 })
    }
    let body: { title?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body' },
        { status: 400 }
      )
    }
    const user = await loadSessionUserRecord(ctx.user.id as UserId)
    const result = await updateProject(projectId, body?.title, undefined, undefined, user, ctx.agentId, ctx.teamScope)
    if (result.status !== 200 || !('id' in result.json)) {
      const message = 'message' in result.json ? result.json.message : 'Unable to rename board'
      return NextResponse.json(
        { success: false, error: message, message },
        { status: result.status }
      )
    }

    void broadcastBoardChange(projectId as ProjectId, { originUserId: user.id as UserId })
    const { id, title, name } = result.json
    return NextResponse.json({ success: true, project: { id, title, name } })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred while renaming the board' },
      { status: 500 }
    )
  }

  })(request)
}
