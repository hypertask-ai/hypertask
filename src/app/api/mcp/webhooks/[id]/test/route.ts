import type { ProjectId } from '@/lib/ids'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { deliverWebhook } from '@/lib/mcp/webhooks/delivery'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    const { id } = await params
    if (!id) {
      return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    }

    const sub = await prisma.webhookSubscription.findFirst({
      where: { id, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { id: true, url: true, secret: true, projectId: true, active: true },
    })
    if (!sub) {
      return NextResponse.json(
        { success: false, error: 'Subscription not found or access denied' },
        { status: 404 }
      )
    }

    const delivered = await deliverWebhook(sub, {
      event: 'ping',
      data: {
        projectId: sub.projectId as ProjectId | null,
        message: 'Test ping from Hypertask',
      },
    })

    return NextResponse.json({ success: true, delivered })
  } catch (error) {
    console.error('[MCP Webhooks] test error:', error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
