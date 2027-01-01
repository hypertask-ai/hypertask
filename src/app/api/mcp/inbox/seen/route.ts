import type { UserId } from "@/lib/ids"
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { parseInt32Id } from '@/lib/mcp/parseInt32Id'
import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'

const MAX_NOTIFICATION_IDS = 100
const EMPTY_IDS_ERROR = 'notification_ids must be a non-empty array.'

const inboxSeenBodySchema = z.object(
  {
    notification_ids: z
      .array(z.unknown(), EMPTY_IDS_ERROR)
      .min(1, EMPTY_IDS_ERROR)
      .max(MAX_NOTIFICATION_IDS, `notification_ids cannot exceed ${MAX_NOTIFICATION_IDS} entries.`)
      .transform((rawIds) => [
        ...new Set(
          rawIds
            .map((value) =>
              typeof value === 'number' || typeof value === 'string'
                ? Number(value)
                : Number.NaN
            )
            .filter((id) => parseInt32Id(id) !== null)
        ),
      ])
      .refine(
        (ids) => ids.length > 0,
        `Provide between 1 and ${MAX_NOTIFICATION_IDS} valid notification ids.`
      ),
  },
  'JSON body must be an object.'
)

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.'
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

    const unknownField = refuseUnknownFields(body, Object.keys(inboxSeenBodySchema.shape))
    if (unknownField) return unknownField

    const parsed = inboxSeenBodySchema.safeParse(body)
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
      void broadcastInboxChange(ctx.user.id as UserId, { originUserId: ctx.user.id as UserId })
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
