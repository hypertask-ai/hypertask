import type { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'

import { DATABASE_INT_MAX, type TaskId } from '@/lib/ids'
import { MAX_PAGE_LIMIT } from '@/lib/mcp-server/validations/common/pagination'
import { namesRealCalendarDay, parseUpdatedSince, projectRows } from '@/lib/mcp/listQuery'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { rejectUnknownFields } from '@/lib/mcp/rejectUnknownFields'

function attachmentDownloadHint(taskId: TaskId, attachmentId: number) {
  return `GET /api/mcp/tasks/attachments?task_id=${taskId}&attachment_id=${attachmentId} with the same bearer token. fileSource is not an agent download.`
}

function withAttachmentDownloadHints<T extends { id: number; attachments?: Array<{ id: number }> }>(
  task: T,
  enabled: boolean,
): T {
  if (!enabled || !task.attachments?.length) return task
  return {
    ...task,
    attachments: task.attachments.map((attachment) => ({
      ...attachment,
      download: attachmentDownloadHint(task.id as TaskId, attachment.id),
    })),
  }
}

const LABEL_ID_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function findInvalidDateParam(params: Record<string, string | undefined>): string | null {
  for (const [name, value] of Object.entries(params)) {
    if (value && (!parseUpdatedSince(value) || !namesRealCalendarDay(value))) return name
  }
  return null
}

function isLabelIdParam(raw: string): boolean {
  const l = raw.trim()
  return l.length > 0 && (/^\d+$/.test(l) || LABEL_ID_UUID_RE.test(l))
}

function parseIntegerParam(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null

  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : null
}

function validationError(message: string) {
  return NextResponse.json(
    {
      success: false,
      error: 'Validation error',
      message
    },
    { status: 400 }
  )
}

function rejectUnknownTaskFields(
  fields: string[],
  knownFields: readonly string[],
  request: Request,
): NextResponse | null {
  return rejectUnknownFields(fields, ['ticket', ...knownFields], request)
}

function projectTaskRows<T extends { ticketNumber?: unknown }>(rows: T[], fields: string[]): T[] {
  if (fields.length === 0) return rows
  return projectRows(rows.map((row) => ({ ...row, ticket: row.ticketNumber })), fields)
}

function parsePositiveIntegerParam(searchParams: URLSearchParams, name: string, aliases: readonly string[] = []): { ok: true; value: number | null } | { ok: false; response: NextResponse } {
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

function parseNonNegativeIntegerParam(searchParams: URLSearchParams, name: string, defaultValue: number): { ok: true; value: number } | { ok: false; response: NextResponse } {
  const raw = searchParams.get(name)
  if (raw === null) return { ok: true, value: defaultValue }

  const value = parseIntegerParam(raw)
  if (value === null || value > DATABASE_INT_MAX) {
    return { ok: false, response: validationError(`${name} must be a non-negative integer`) }
  }

  return { ok: true, value }
}

function parseLimitParam(searchParams: URLSearchParams): { ok: true; value: number | null } | { ok: false; response: NextResponse } {
  const result = parsePositiveIntegerParam(searchParams, 'limit')
  if (result.ok && (result.value ?? 1) <= MAX_PAGE_LIMIT) return result
  return { ok: false, response: validationError(`limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`) }
}

function parseTaskIdList(raw: string | null): { ok: true; value: number[] | null } | { ok: false; message: string } {
  if (!raw) return { ok: true, value: null }
  const parts = raw.split(',').filter((part) => part.trim() !== '')
  const ids: number[] = []
  for (const part of parts.length > 0 ? parts : [raw]) {
    const parsed = parsePositiveInt32(part, 'task_id')
    if (!parsed.ok) return parsed
    if (parsed.value !== null) ids.push(parsed.value)
  }
  return { ok: true, value: ids }
}

function buildDueDateFilter(
  hasDueDate: boolean | undefined,
  before: string | undefined,
  after: string | undefined,
): Prisma.DateTimeNullableFilter | null | undefined {
  if (!before && !after) {
    if (hasDueDate === undefined) return undefined
    return hasDueDate ? { not: null } : null
  }
  return {
    ...(hasDueDate ? { not: null } : {}),
    ...(before ? { lte: new Date(before) } : {}),
    ...(after ? { gte: new Date(after) } : {}),
  }
}

function buildLabelFilter(labels: string[]): Prisma.TaskWhereInput['taskLabels'] {
  const trimmed = labels.map(l => l.trim()).filter(l => l.length > 0)
  if (trimmed.length === 0) return undefined

  const labelIds = trimmed.filter(isLabelIdParam)
  const labelNames = trimmed.filter(l => !isLabelIdParam(l))
  return {
    some: {
      OR: [
        ...(labelIds.length > 0 ? [{ labelId: { in: labelIds } }] : []),
        ...(labelNames.length > 0 ? [{ label: { value: { in: labelNames } } }] : [])
      ]
    }
  }
}

function buildPresenceFilter(present: boolean) {
  return present ? { some: {} } : { none: {} }
}

function buildTaskOrderBy(sortBy: string, sortOrder: Prisma.SortOrder): Prisma.TaskOrderByWithRelationInput[] {
  switch (sortBy) {
    case 'createdAt':
      return [{ createdAt: sortOrder }, { id: 'asc' }]
    case 'updatedAt':
      return [{ updatedAt: { sort: sortOrder, nulls: 'last' } }, { id: 'asc' }]
    case 'dueDate':
      return [{ dueDate: sortOrder }, { id: 'asc' }]
    case 'priority':
      return [{ priority: { Priority_Value: sortOrder } }, { id: 'asc' }]
    case 'title':
      return [{ title: sortOrder }, { id: 'asc' }]
    case 'id':
      return [{ id: sortOrder }]
    default:
      return [{ updatedAt: 'desc' }, { id: 'asc' }]
  }
}

export {
  attachmentDownloadHint,
  buildDueDateFilter,
  buildLabelFilter,
  buildPresenceFilter,
  buildTaskOrderBy,
  findInvalidDateParam,
  parseLimitParam,
  parseNonNegativeIntegerParam,
  parsePositiveIntegerParam,
  parseTaskIdList,
  projectTaskRows,
  rejectUnknownTaskFields,
  validationError,
  withAttachmentDownloadHints,
}
