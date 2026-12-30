import type { Notification } from '@prisma/client'
import type { z } from 'zod'
import type { inboxListIdsSchema } from '@/lib/mcp/registry/inbox'

type InboxRow = Pick<Notification, 'projectId' | 'taskId' | 'userId' | 'seen'> & { waitingOnSynthetic?: boolean }

export type InboxFilter = Omit<z.infer<typeof inboxListIdsSchema>, 'project' | 'projectId'> & { projectIds: readonly number[] }

function matchesState(row: InboxRow, state: InboxFilter['state']): boolean {
  if (state === undefined || state === 'all') return true
  if (state === 'waiting') return row.waitingOnSynthetic === true
  return row.waitingOnSynthetic !== true && row.seen === (state === 'read')
}

export function isFiltered({ projectIds, task_id, user_id, state }: InboxFilter): boolean {
  return projectIds.length > 0 || task_id !== undefined || user_id !== undefined || (state !== undefined && state !== 'all')
}

export function filterInboxRows<Row extends InboxRow>(rows: readonly Row[], filter: InboxFilter): Row[] {
  return rows.filter((row) =>
    (filter.projectIds.length === 0 || (row.projectId != null && filter.projectIds.includes(row.projectId))) &&
    (filter.task_id === undefined || row.taskId === filter.task_id) &&
    (filter.user_id === undefined || row.userId === filter.user_id) &&
    matchesState(row, filter.state))
}
