import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, mcpRouteUnauthorizedResponse as mcpUnauthorizedResponse, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { loadTaskAgentLog } from '@/lib/agentRuns/taskAgentLog'
import type { AgentId, TaskId } from '@/lib/ids'

export const dynamic = 'force-dynamic'

const noStore = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ taskId: `${TaskId}` | string }> },
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) return await mcpUnauthorizedResponse(request)

    const identifier = (await params).taskId.trim()
    const rawLimit = request.nextUrl.searchParams.get('limit') ?? '20'
    const limit = Number(rawLimit)
    if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1) {
      return noStore({ success: false, error: 'limit must be a positive integer' }, 400)
    }
    const rawOffset = request.nextUrl.searchParams.get('offset') ?? '0'
    const offset = Number(rawOffset)
    if (!/^\d+$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset > 2_147_483_647) {
      return noStore({ success: false, error: 'offset must be a non-negative integer' }, 400)
    }
    const numericId: TaskId | number = Number(identifier)
    const ticketNumber = /^[A-Za-z][A-Za-z0-9_-]*-\d+$/.test(identifier)
    if (!ticketNumber && (!/^\d+$/.test(identifier) || !Number.isSafeInteger(numericId) || numericId < 1)) {
      return noStore({ success: false, error: 'Invalid task identifier' }, 400)
    }
    const task = await findTaskByIdentifier(
      ctx.user,
      ticketNumber ? { ticket_number: identifier.toUpperCase() } : { task_id: numericId },
      ctx.agentId, undefined, ctx.teamScope
    )
    if (!task) return noStore({ success: false, error: 'Task not found or access denied' }, 404)

    const agentId = request.nextUrl.searchParams.get('agent_id') as AgentId | null
    if (agentId !== null && !agentId.trim()) {
      return noStore({ success: false, error: 'agent_id must not be empty' }, 400)
    }
    const activities = await loadTaskAgentLog({
      taskId: task.id,
      userId: ctx.user.id,
      callerAgentId: ctx.agentId,
      teamScope: ctx.teamScope,
      limit,
      offset,
      agentId,
    })
    return noStore({ success: true, activities })
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) {
      identifierResponse.headers.set('Cache-Control', 'private, no-store')
      return identifierResponse
    }
    console.error('[MCP] task agent activity read failed', error)
    return noStore({ success: false, error: 'Failed to read task agent activity' }, 500)
  }

  })(request)
}
