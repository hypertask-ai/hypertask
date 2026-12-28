import type { TaskId } from '@/lib/ids'
import type { Prisma } from '@prisma/client'
import prisma from '@/lib/prisma'

const TASK_STAR_LOCK_CLASS = 1_446_420_611
export const TASK_INBOX_REMINDER_LOCK_CLASS = 1_446_420_610

async function runWithTaskLock<T>(
  tx: Prisma.TransactionClient,
  lockClass: number,
  taskId: TaskId | number,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockClass}::int, ${taskId}::int)`
  return operation(tx)
}

async function withTaskWriteLock<T>(
  lockClass: number,
  taskId: TaskId | number,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return prisma.$transaction((tx) => runWithTaskLock(tx, lockClass, taskId, operation))
}

export function withTaskStarWriteLock<T>(
  taskId: TaskId | number,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return withTaskWriteLock(TASK_STAR_LOCK_CLASS, taskId, operation)
}

export function withTaskInboxWriteLock<T>(
  taskId: TaskId | number,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return withTaskWriteLock(TASK_INBOX_REMINDER_LOCK_CLASS, taskId, operation)
}

export function withTaskReminderLock<T>(
  tx: Prisma.TransactionClient,
  taskId: TaskId | number,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return runWithTaskLock(tx, TASK_INBOX_REMINDER_LOCK_CLASS, taskId, operation)
}
