import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'
import { TASK_INBOX_REMINDER_LOCK_CLASS } from '@/lib/taskCardActions/writeLocks'
import { nextReminderRevision } from '@/utils/controllers/reminders/revision'

interface InboxUnarchiveResponse {
  success: boolean
  unarchived_count: number
}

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
    const user = ctx.user;
    let body: { notification_ids?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON body.' },
        { status: 400 }
      )
    }

    const rawIds = body.notification_ids
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'notification_ids must be a non-empty array.' },
        { status: 400 }
      )
    }

    const notificationIds = rawIds
      .map((id) => (typeof id === 'number' ? id : parseInt(String(id), 10)))
      .filter((id) => !isNaN(id) && id > 0)

    if (notificationIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No valid notification ids provided.' },
        { status: 400 }
      )
    }

    const restorable = {
      id: { in: notificationIds },
      userId: user.id,
      agentId: null,
      type: { not: 'AgentBoardAccessRequest' as const },
      ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}),
      status: 'Archive' as const,
    }
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.notification.findMany({ where: restorable, select: { taskId: true } })
      const taskIds = [...new Set(rows.flatMap(({ taskId }) => taskId === null ? [] : [taskId]))].sort((a, b) => a - b)
      for (const taskId of taskIds) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_INBOX_REMINDER_LOCK_CLASS}::int, ${taskId}::int)`
      }
      const restored = await tx.notification.updateMany({
        where: restorable,
        data: { status: 'Normal', archivedAt: null },
      })
      if (restored.count === 0 || taskIds.length === 0) return restored

      const reminders = await tx.reminder.findMany({
        where: { userId: user.id, taskId: { in: taskIds }, status: 'Normal' },
      })
      if (reminders.length === 0) return restored
      await tx.reminder.updateMany({
        where: { id: { in: reminders.map(({ id }) => id) } },
        data: { status: 'Archive', updatedAt: nextReminderRevision(reminders) },
      })
      const { syncMyTasksSnoozeFromReminder } = await import('@/utils/controllers/tasks/myTasksSnooze')
      for (const taskId of new Set(reminders.map((reminder) => reminder.taskId))) {
        await syncMyTasksSnoozeFromReminder({ userId: user.id, taskId, snoozeUntil: null, client: tx })
      }
      return restored
    })

    const response: InboxUnarchiveResponse = {
      success: true,
      unarchived_count: result.count,
    }

    void broadcastInboxChange(user.id, { originUserId: user.id })

    return NextResponse.json(response)
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
      },
      { status: 500 }
    )
  }

  })(request)
}
