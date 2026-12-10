import { NextResponse } from 'next/server'
import { mapOpenBlockingTasksForRead } from '@/lib/blockingTasks'
import { columnRole } from '@/lib/mcp/boards/columnRole'
import { parseUpdatedSince } from '@/lib/mcp/listQuery'
import type { McpAgentSummary } from '@/lib/mcp/agents'
import type { McpTaskAssignee } from '@/lib/mcp/tasks/types'

export const HTPR_8742_ATTACHMENT_DOWNLOAD_HINT_FLAG = 'htpr-8742-attachment-download-hint'

export function attachmentDownloadHint(taskId: number, attachmentId: number) {
  return `GET /api/mcp/tasks/attachments?task_id=${taskId}&attachment_id=${attachmentId} with the same bearer token. fileSource is not an agent download.`
}

export function withAttachmentDownloadHints<T extends { id: number; attachments?: Array<{ id: number }> }>(
  task: T,
  enabled: boolean,
): T {
  if (!enabled || !task.attachments?.length) return task
  return {
    ...task,
    attachments: task.attachments.map((attachment) => ({
      ...attachment,
      download: attachmentDownloadHint(task.id, attachment.id),
    })),
  }
}

export const mcpDoneNameFallback = (title: string) => columnRole(title) === 'done'

export interface ParentTaskSummary {
  id: number
  ticketNumber?: string
  title: string
  uniqueIndex: number
}

export interface TaskListItem {
  id: number
  blockerCommentId?: number | null
  waitingOnUserId?: number | null
  ticketNumber?: string
  previousTicketNumbers?: string[]
  title: string
  description: string
  section: string
  sectionId?: number
  sectionIsDone: boolean
  boardId: number
  boardTitle: string
  parent_id?: number
  parent_task?: ParentTaskSummary
  sub_tasks: ParentTaskSummary[]
  projectId: number
  status: 'Normal' | 'Archive' | 'Deleted'
  priority?: string
  dueDate?: string
  assignees: McpTaskAssignee[]
  assigneeCount: number
  labels: Array<{
    id: string | number
    name: string
  }>
  labelCount: number
  commentCount: number
  savedContent: Array<{ id: string; type: string }>
  createdAt: string
  updatedAt?: string
  permanentlyDeleteAt: string | null
  agent?: McpAgentSummary
  uniqueIndex?: number
  url?: string
  blockingTasks?: ReturnType<typeof mapOpenBlockingTasksForRead>
  link?: {
    url: string
    format: string
    example: string
  }
}

export interface ListTasksResponse {
  success: boolean
  tasks: TaskListItem[]
  total: number
  limit: number
  offset: number
  nextCursor: string | null
  metadata?: {
    projectCount?: number
    sectionCount?: number
  }
}

const LABEL_ID_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function findInvalidDateParam(params: Record<string, string | undefined>): string | null {
  for (const [name, value] of Object.entries(params)) {
    if (value && !parseUpdatedSince(value)) return name
  }
  return null
}

export function isLabelIdParam(raw: string): boolean {
  const l = raw.trim()
  return l.length > 0 && (/^\d+$/.test(l) || LABEL_ID_UUID_RE.test(l))
}

function parseIntegerParam(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null

  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : null
}

export function validationError(message: string) {
  return NextResponse.json(
    {
      success: false,
      error: 'Validation error',
      message
    },
    { status: 400 }
  )
}

export function parsePositiveIntegerParam(searchParams: URLSearchParams, name: string, aliases: readonly string[] = []): { ok: true; value: number | null } | { ok: false; response: NextResponse } {
  const raw = [name, ...aliases]
    .map((key) => searchParams.get(key))
    .find((value) => value !== null) ?? null
  if (raw === null) return { ok: true, value: null }

  const value = parseIntegerParam(raw)
  if (value === null || value <= 0) {
    return { ok: false, response: validationError(`${name} must be a positive integer`) }
  }

  return { ok: true, value }
}

export function parseNonNegativeIntegerParam(searchParams: URLSearchParams, name: string, defaultValue: number): { ok: true; value: number } | { ok: false; response: NextResponse } {
  const raw = searchParams.get(name)
  if (raw === null) return { ok: true, value: defaultValue }

  const value = parseIntegerParam(raw)
  if (value === null) {
    return { ok: false, response: validationError(`${name} must be a non-negative integer`) }
  }

  return { ok: true, value }
}

export const TASK_SORT_FIELDS = ['createdAt', 'updatedAt', 'dueDate', 'priority', 'title', 'id'] as const

export function buildTaskOrderBy(sortBy: string, sortOrder: string): any[] {
  const orderBy: any[] = []
  if (sortBy === 'createdAt') {
    orderBy.push({ createdAt: sortOrder }, { id: 'asc' })
  } else if (sortBy === 'updatedAt') {
    orderBy.push({ updatedAt: { sort: sortOrder, nulls: 'last' } }, { id: 'asc' })
  } else if (sortBy === 'dueDate') {
    orderBy.push({ dueDate: sortOrder }, { id: 'asc' })
  } else if (sortBy === 'priority') {
    orderBy.push({ priority: { Priority_Value: sortOrder } }, { id: 'asc' })
  } else if (sortBy === 'title') {
    orderBy.push({ title: sortOrder }, { id: 'asc' })
  } else if (sortBy === 'id') {
    orderBy.push({ id: sortOrder })
  } else {
    orderBy.push({ updatedAt: 'desc' }, { id: 'asc' })
  }
  return orderBy
}
