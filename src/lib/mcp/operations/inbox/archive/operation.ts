import type { AgentId, TaskId, UserId } from "@/lib/ids"
import { lockTaskTeamScope, TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess"
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body'
import prisma from '@/lib/prisma'
import { broadcastInboxChange } from '@/lib/realtime/server'
import { withTaskReminderLock } from '@/lib/taskCardActions/writeLocks'
import {
  cancelInboxReminderJob,
  cancelInboxReminderRevisionJob,
  cancelLegacyInboxReminderJobIfSafe,
  scheduleInboxReminderJob,
} from '@/utils/controllers/reminders/inboxReminderJobs'
import { nextReminderRevision } from '@/utils/controllers/reminders/revision'
import { syncMyTasksSnoozeFromReminder } from '@/utils/controllers/tasks/myTasksSnooze'
import { RefusalError } from '@/lib/api/refusal'
import { inboxArchiveOperation, type InboxArchiveResponse } from '@/lib/mcp/registry/inbox'

class ReminderSelectionConflict extends RefusalError {
  constructor(message: string) {
    super({ status: 409, reason: 'inbox_selection_changed', message })
  }
}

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
    const user = ctx.user
    let body: { notification_ids?: unknown; remind_at?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON body.' },
        { status: 400 }
      )
    }

    const unknownField = refuseUnknownFields(body, Object.keys(inboxArchiveOperation.restRequest.shape))
    if (unknownField) return unknownField

    const parsed = inboxArchiveOperation.restRequest.safeParse({ notification_ids: body.notification_ids, remind_at: body.remind_at })
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0].message },
        { status: 400 }
      )
    }
    const { notification_ids: notificationIds, remind_at: remindAt } = parsed.data

    const notifications = await prisma.notification.findMany({
      where: {
        id: { in: notificationIds },
        userId: user.id,
        agentId: null,
        type: { not: 'AgentBoardAccessRequest' },
        ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}),
        ...(remindAt ? { status: 'Normal' as const } : {}),
      },
      select: {
        id: true,
        taskId: true,
        projectId: true,
      },
    })

    if (remindAt) {
      if (
        notifications.length !== notificationIds.length ||
        notifications.some((item) => item.taskId === null || item.projectId === null)
      ) {
        return NextResponse.json(
          { success: false, error: 'One or more Inbox items are unavailable.' },
          { status: 404 }
        )
      }

      const hideOnMyTasks = true
      const reminders = await prisma.$transaction(async (tx) => {
        const candidateTaskIds = [...new Set(notifications.map((item) => item.taskId!))].sort((a, b) => a - b)
        for (const candidateTaskId of candidateTaskIds) {
          await withTaskReminderLock(tx, candidateTaskId as TaskId, () =>
            lockTaskTeamScope(tx, candidateTaskId as TaskId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope))
        }
        const lockedNotifications = await tx.notification.findMany({
          where: { id: { in: notificationIds }, userId: user.id, agentId: null, type: { not: 'AgentBoardAccessRequest' }, status: 'Normal', ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}) },
          select: { id: true, taskId: true, projectId: true },
        })
        if (
          lockedNotifications.length !== notificationIds.length ||
          lockedNotifications.some((item) => item.taskId === null || item.projectId === null)
        ) {
          throw new ReminderSelectionConflict('Inbox selection changed before the reminder was saved.')
        }
        const tasks = [...new Map(lockedNotifications.map((item) => [item.taskId!, item])).values()]
        const taskIds = tasks.map((item) => item.taskId!)
        const existingReminders = taskIds.length === 0
          ? []
          : await tx.reminder.findMany({
              where: { userId: user.id, taskId: { in: taskIds } },
              orderBy: { id: 'asc' },
            })
        const remindersByTask = new Map<number, typeof existingReminders>()
        for (const reminder of existingReminders) {
          const taskReminders = remindersByTask.get(reminder.taskId)
          if (taskReminders) taskReminders.push(reminder)
          else remindersByTask.set(reminder.taskId, [reminder])
        }
        const saved = []
        for (const item of tasks) {
          const existing = remindersByTask.get(item.taskId!) ?? []
          const writeRevision = nextReminderRevision(existing)
          const active = existing.filter((reminder) => reminder.status === 'Normal')
          if (active.length > 1) {
            await tx.reminder.updateMany({
              where: { id: { in: active.slice(1).map((reminder) => reminder.id) } },
              data: { status: 'Archive', updatedAt: writeRevision },
            })
          }
          const previous = active[0] ?? null
          const [reminderResult, syncResult] = await Promise.allSettled([
            (async () => previous
              ? tx.reminder.update({
                  where: { id: previous.id },
                  data: {
                    projectId: item.projectId!,
                    remindAt,
                    updatedAt: writeRevision,
                    invokeCondition: 'DurationComplete',
                  },
                })
              : tx.reminder.create({
                  data: {
                    userId: user.id,
                    taskId: item.taskId!,
                    projectId: item.projectId!,
                    remindAt,
                    updatedAt: writeRevision,
                    invokeCondition: 'DurationComplete',
                  },
                }))(),
            (async () => {
              if (!hideOnMyTasks) return
              await syncMyTasksSnoozeFromReminder({
                userId: user.id,
                taskId: item.taskId!,
                snoozeUntil: remindAt,
                client: tx,
              })
            })(),
          ])
          if (reminderResult.status === 'rejected') throw reminderResult.reason
          if (syncResult.status === 'rejected') throw syncResult.reason
          saved.push({ reminder: reminderResult.value, previous })
        }
        await tx.notification.updateMany({
          where: { userId: user.id, agentId: null, type: { not: 'AgentBoardAccessRequest' }, taskId: { in: tasks.map((item) => item.taskId!) }, status: 'Normal', ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}) },
          data: { status: 'Archive', archivedAt: new Date() },
        })
        return saved
      })

      const deliveryResults = await Promise.allSettled(
        reminders.map(async ({ reminder, previous }) => {
          await Promise.all([
            cancelInboxReminderJob(reminder.userId, reminder.taskId),
            cancelInboxReminderRevisionJob(previous),
            cancelLegacyInboxReminderJobIfSafe(reminder.userId, reminder.taskId),
          ])
          await scheduleInboxReminderJob(reminder, remindAt)
        })
      )
      const deliveryPending = deliveryResults.some((result) => result.status === 'rejected')
      void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId })
      return NextResponse.json(
        {
          success: true,
          archived_count: notificationIds.length,
          reminder_count: reminders.length,
          delivery_pending: deliveryPending,
          delivery_mode: deliveryPending ? 'database_sweep' : 'scheduled_job',
        },
        { status: deliveryPending ? 202 : 200 }
      )
    }

    const taskIds = [...new Set(notifications.flatMap(({ taskId }) => taskId === null ? [] : [taskId]))]

    const siblingUpdate = taskIds.length === 0 ? null : prisma.notification.updateMany({
      where:{
        id:{notIn:notificationIds},
        taskId:{in:taskIds},
        userId:user.id,
        agentId: null,
        type: { not: "AgentBoardAccessRequest" },
        ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}),
        status:{not:"Deleted"}
      },
      data:{
        status:"Deleted",
      }
    })

    const selectedUpdate = prisma.notification.updateMany({
      where: {
        id: { in: notificationIds },
        userId: user.id,
        agentId: null,
        type: { not: 'AgentBoardAccessRequest' },
        ...(ctx.agentId || ctx.teamScope != null ? { AND: [notificationBoardAccessWhere(user.id, ctx.agentId, ctx.teamScope)] } : {}),
      },
      data: {
        status: 'Archive',
        archivedAt: new Date(),
      },
    })
    const [result] = await Promise.all([selectedUpdate, siblingUpdate])

    const response: InboxArchiveResponse = {
      success: true,
      archived_count: result.count,
    }

    void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId })

    return NextResponse.json(response)
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    if (error instanceof ReminderSelectionConflict) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 })
    }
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
