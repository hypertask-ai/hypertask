import type { UserId } from '@/lib/ids'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'
import { inboxUnarchiveOperation, type InboxUnarchiveResponse } from '@/lib/mcp/registry/inbox'
import { TASK_INBOX_REMINDER_LOCK_CLASS } from '@/lib/taskCardActions/writeLocks'
import { nextReminderRevision } from '@/utils/controllers/reminders/revision'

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

    const unknownField = refuseUnknownFields(body, Object.keys(inboxUnarchiveOperation.restRequest.shape))
    if (unknownField) return unknownField

    const parsed = inboxUnarchiveOperation.restRequest.safeParse({ notification_ids: body.notification_ids })
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }
    const notificationIds = parsed.data.notification_ids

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
      if (taskIds.length === 1) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_INBOX_REMINDER_LOCK_CLASS}::int, ${taskIds[0]}::int)`
      } else if (taskIds.length > 1) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_INBOX_REMINDER_LOCK_CLASS}::int, task_id) FROM unnest(${taskIds}::int[]) AS task_id`
      }
      const restored = await tx.notification.updateMany({
        where: restorable,
        data: { status: 'Normal', archivedAt: null },
      })
      if (restored.count === 0 || taskIds.length === 0) return restored

      const reminders = await tx.reminder.findMany({
        where: { userId: user.id, taskId: { in: taskIds }, status: 'Normal' },
        select: { id: true, taskId: true, createdAt: true, updatedAt: true, remindAt: true },
      })
      if (reminders.length === 0) return restored
      await tx.reminder.updateMany({
        where: { id: { in: reminders.map(({ id }) => id) } },
        data: { status: 'Archive', updatedAt: nextReminderRevision(reminders) },
      })
      const { syncMyTasksSnoozeFromReminder } = await import('@/utils/controllers/tasks/myTasksSnooze')
      await syncMyTasksSnoozeFromReminder({
        userId: user.id,
        taskIds: [...new Set(reminders.map((reminder) => reminder.taskId))],
        snoozeUntil: null,
        client: tx,
      })
      return restored
    })

    const response: InboxUnarchiveResponse = {
      success: true,
      unarchived_count: result.count,
    }

    void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId })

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
