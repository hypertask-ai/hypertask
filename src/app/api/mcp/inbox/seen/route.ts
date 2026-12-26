import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'
import { inboxSeenOperation } from '@/lib/mcp/registry/inbox'

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.',
        'invalid_token'
      )
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON body.' },
        { status: 400 }
      )
    }

    const parsed = inboxSeenOperation.restRequest.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }
    const notificationIds = parsed.data.notification_ids

    const result = await prisma.notification.updateMany({
      where: {
        id: { in: notificationIds },
        userId: ctx.user.id,
        type: { not: 'AgentBoardAccessRequest' },
        ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope)] } : {}),
        seen: false,
      },
      data: { seen: true },
    })

    if (result.count > 0) {
      void broadcastInboxChange(ctx.user.id, { originUserId: ctx.user.id })
    }

    return NextResponse.json({
      success: true,
      seen_count: result.count,
    })
  } catch (error) {
    console.error('Error marking inbox notifications seen:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}
