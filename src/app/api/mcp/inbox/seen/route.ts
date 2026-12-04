import { z } from 'zod'
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'

const MAX_NOTIFICATION_IDS = 100
const seenSchema = z.object({ notification_ids: z.array(z.unknown()).min(1).max(MAX_NOTIFICATION_IDS) }).passthrough()
const notificationIdSchema = z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().positive().max(2147483647))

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

    const body = await request.json().catch(() => undefined)
    if (body === undefined) {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON body.' },
        { status: 400 }
      )
    }

    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: 'JSON body must be an object.' },
        { status: 400 }
      )
    }

    const rawIds = (body as Record<string, unknown>).notification_ids
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'notification_ids must be a non-empty array.' },
        { status: 400 }
      )
    }
    if (rawIds.length > MAX_NOTIFICATION_IDS) {
      return NextResponse.json(
        { success: false, error: `notification_ids cannot exceed ${MAX_NOTIFICATION_IDS} entries.` },
        { status: 400 }
      )
    }

    const parsed = seenSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ success: false, error: 'notification_ids must be a non-empty array.' }, { status: 400 })

    const notificationIds = [
      ...new Set(
        parsed.data.notification_ids.flatMap((value) => {
          const id = notificationIdSchema.safeParse(value)
          return id.success ? [id.data] : []
        })
      ),
    ]

    if (notificationIds.length === 0) {
      return NextResponse.json(
        { success: false, error: `Provide between 1 and ${MAX_NOTIFICATION_IDS} valid notification ids.` },
        { status: 400 }
      )
    }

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
