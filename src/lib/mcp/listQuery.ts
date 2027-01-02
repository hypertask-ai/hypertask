import type { Project } from '@prisma/client'
import { DATABASE_INT_MAX } from '@/lib/ids'
import { RefusalError } from '@/lib/api/refusalError'

export const LIST_FILTER_KEYS = [
  'section',
  'section_not',
  'label',
  'assignee',
  'status',
  'updated_since',
  'has_pr',
] as const

export type ListFilterKey = (typeof LIST_FILTER_KEYS)[number]

export type ListFilter = {
  section?: string
  section_not?: string | string[]
  label?: string | string[]
  assignee?: string | number
  status?: string
  updated_since?: string
  has_pr?: string
}

export type ParsedListQuery = {
  query?: string
  filter: ListFilter
  sort?: string
  sortBy?: string
  sortOrder?: 'asc' | 'desc'
  fields: string[]
  limit?: number
  cursor?: string
}

export const TASK_SEARCH_SORT_FIELDS = ['id', 'createdAt', 'updatedAt', 'title', 'dueDate', 'ticketNumber'] as const

export const HAS_PR_VALUES = [
  'red',
  'failing',
  'checks_red',
  'true',
  'yes',
  'false',
  'no',
  'none',
  'open',
  'green',
  'passing',
  'merged',
] as const

export type HasPrValue = (typeof HAS_PR_VALUES)[number]

export type TaskStatusValue = 'Normal' | 'Archive' | 'Deleted'

export type AssigneeFilter =
  | { ok: true; kind: 'me' | 'unassigned' }
  | { ok: true; kind: 'ids'; userIds: number[] }
  | { ok: false; error: string }

export class ListQueryParseError extends RefusalError {
  constructor(message: string) {
    super({ status: 400, reason: 'invalid_field', message, forwarded: true })
    this.name = 'ListQueryParseError'
  }
}

export const FIELDS_DEFAULT_LIMIT = 20

export function normalizeTaskStatus(value?: string | null): TaskStatusValue | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'open' || normalized === 'active' || normalized === 'normal') return 'Normal'
  if (normalized === 'archive' || normalized === 'archived') return 'Archive'
  if (normalized === 'deleted' || normalized === 'delete') return 'Deleted'
  return null
}

export function parseTaskStatusParam<T extends TaskStatusValue>(
  raw: string | null,
  allowed: readonly T[],
): T | 'Normal' | null {
  if (!raw) return 'Normal'
  const status = normalizeTaskStatus(raw)
  return allowed.find((value) => value === status) ?? null
}

export function resolveListLimit(listQuery: ParsedListQuery, fallback: number, max = 100): number {
  if (listQuery.limit) return Math.min(listQuery.limit, max)
  if (listQuery.fields.length > 0) return Math.min(FIELDS_DEFAULT_LIMIT, max)
  return Math.min(fallback, max)
}

export function parseSort(
  sort?: string | null,
): { sortBy?: string; sortOrder?: 'asc' | 'desc' } {
  if (!sort) return {}
  const trimmed = sort.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('-')) {
    return { sortBy: trimmed.slice(1), sortOrder: 'desc' }
  }
  const colon = trimmed.lastIndexOf(':')
  if (colon > 0) {
    const field = trimmed.slice(0, colon)
    const dir = trimmed.slice(colon + 1).toLowerCase()
    if (dir === 'asc' || dir === 'desc') {
      return { sortBy: field, sortOrder: dir }
    }
  }
  return { sortBy: trimmed, sortOrder: 'asc' }
}

export function parseFields(raw?: string | string[] | null): string[] {
  if (!raw) return []
  const parts = Array.isArray(raw) ? raw.flatMap((item) => item.split(',')) : raw.split(',')
  return parts.map((part) => part.trim()).filter(Boolean)
}

function asStringArray(value: unknown): string[] {
  if (value == null) return []
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

export function parseSectionNot(value: unknown): string[] {
  return [...new Set(asStringArray(value))]
}

const isText = (value: unknown) => typeof value === 'string'
const TEXT_FILTER = { expected: 'a string', accepts: isText }
const TEXT_LIST_FILTER = {
  expected: 'a string or a list of strings',
  accepts: (value: unknown) => isText(value) || (Array.isArray(value) && value.every(isText)),
}

const FILTER_VALUE_RULES: Record<ListFilterKey, { expected: string; accepts: (value: unknown) => boolean }> = {
  section: TEXT_FILTER,
  section_not: TEXT_LIST_FILTER,
  label: TEXT_LIST_FILTER,
  assignee: { expected: 'a string or a number', accepts: (value) => isText(value) || typeof value === 'number' },
  status: TEXT_FILTER,
  updated_since: TEXT_FILTER,
  has_pr: { expected: 'a string or a boolean', accepts: (value) => isText(value) || typeof value === 'boolean' },
}

export function unknownFilterKeyMessage(name: string, supported: readonly string[]): string {
  return `Unknown filter key "${name}". Use one of: ${supported.join(', ')}`
}

function assertFilterShape(input: Record<string, unknown>, supported: readonly ListFilterKey[]): void {
  for (const [name, value] of Object.entries(input)) {
    const key = supported.find((known) => known === name)
    if (!key) throw new ListQueryParseError(unknownFilterKeyMessage(name, supported))
    const { expected, accepts } = FILTER_VALUE_RULES[key]
    if (value !== undefined && value !== null && !accepts(value)) {
      throw new ListQueryParseError(`filter.${key} must be ${expected}`)
    }
  }
}

function parseFilterValue(raw: unknown, supported: readonly ListFilterKey[] = LIST_FILTER_KEYS): ListFilter {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const input = raw as Record<string, unknown>
  assertFilterShape(input, supported)
  const filter: ListFilter = {}
  if (typeof input.section === 'string' && input.section.trim()) {
    filter.section = input.section.trim()
  }
  const sectionNot = parseSectionNot(input.section_not)
  if (sectionNot.length > 0) filter.section_not = sectionNot
  const labels = asStringArray(input.label)
  if (labels.length === 1) filter.label = labels[0]
  else if (labels.length > 1) filter.label = labels
  if (input.assignee !== undefined && input.assignee !== null && input.assignee !== '') {
    filter.assignee = typeof input.assignee === 'number' ? input.assignee : String(input.assignee)
  }
  if (typeof input.status === 'string' && input.status.trim()) {
    filter.status = normalizeTaskStatus(input.status) ?? input.status.trim()
  }
  if (typeof input.updated_since === 'string' && input.updated_since.trim()) {
    filter.updated_since = input.updated_since.trim()
  }
  if (typeof input.has_pr === 'string' && input.has_pr.trim()) {
    filter.has_pr = input.has_pr.trim()
  } else if (typeof input.has_pr === 'boolean') {
    filter.has_pr = input.has_pr ? 'true' : 'false'
  }
  return filter
}

function parseFilterParam(raw: string | null, supported: readonly ListFilterKey[]): ListFilter {
  if (!raw) return {}
  const trimmed = raw.trim()
  if (!trimmed) return {}
  if (!trimmed.startsWith('{')) {
    throw new ListQueryParseError('filter must be a JSON object')
  }
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ListQueryParseError('filter must be a JSON object')
    }
    return parseFilterValue(parsed, supported)
  } catch (error) {
    if (error instanceof ListQueryParseError) throw error
    throw new ListQueryParseError('filter must be valid JSON')
  }
}

export const ASSIGNED_TO_FILTER_MESSAGE = 'assigned_to must be me, unassigned, or a comma-separated list of user ids'

export function parseAssigneeFilter(value: string | number | undefined): AssigneeFilter {
  if (value === undefined || value === '') {
    return { ok: false, error: 'filter.assignee must be me, unassigned, or a positive user id' }
  }
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value > 0) {
      return { ok: true, kind: 'ids', userIds: [value] }
    }
    return { ok: false, error: 'filter.assignee must be me, unassigned, or a positive user id' }
  }
  const trimmed = value.trim()
  const keyword = trimmed.toLowerCase()
  if (keyword === 'me' || keyword === 'unassigned') {
    return { ok: true, kind: keyword }
  }
  const userIds = trimmed.split(',').map((part) => Number(part.trim()))
  if (userIds.length === 0 || userIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return {
      ok: false,
      error: 'filter.assignee must be me, unassigned, or a comma-separated list of user ids',
    }
  }
  return { ok: true, kind: 'ids', userIds }
}

export function parseUpdatedSince(value?: string | null): Date | null {
  if (!value?.trim()) return null
  if (!namesRealCalendarDay(value)) return null
  const time = Date.parse(value.trim())
  return Number.isNaN(time) ? null : new Date(time)
}

export function namesRealCalendarDay(value: string): boolean {
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/.exec(value.trim())
  if (!parts) return true
  const [, year, month, day] = parts.map(Number)
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function parseNumericCursor(cursor?: string | null): number | null {
  if (!cursor?.trim()) return null
  const trimmed = cursor.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const id = Number(trimmed)
  return id > 0 && id <= DATABASE_INT_MAX ? id : null
}

function assertKnownFilters(filter: ListFilter): void {
  if (filter.assignee !== undefined) {
    const parsed = parseAssigneeFilter(filter.assignee)
    if (!parsed.ok) throw new ListQueryParseError(parsed.error)
  }
  if (filter.updated_since && !parseUpdatedSince(filter.updated_since)) {
    throw new ListQueryParseError('filter.updated_since must be an ISO datetime')
  }
  if (filter.has_pr && !normalizeHasPr(filter.has_pr)) {
    throw new ListQueryParseError(
      'filter.has_pr must be red, failing, true, false, open, green, or merged',
    )
  }
}

export function parseListQueryFromSearchParams(
  searchParams: URLSearchParams,
  allowedFilterKeys: readonly ListFilterKey[] = LIST_FILTER_KEYS,
): ParsedListQuery {
  const filter = {
    ...parseFilterParam(searchParams.get('filter'), allowedFilterKeys),
  }
  for (const key of LIST_FILTER_KEYS) {
    const dotted = searchParams.getAll(`filter.${key}`)
    if (dotted.length === 0) continue
    if (!allowedFilterKeys.includes(key)) throw new ListQueryParseError(unknownFilterKeyMessage(key, allowedFilterKeys))
    if (key === 'label') {
      filter.label = dotted.length === 1 ? dotted[0] : dotted
    } else if (key === 'section_not') {
      filter.section_not = parseSectionNot(dotted.flatMap((value) => parseSectionNot(value)))
    } else if (key === 'assignee') {
      filter.assignee = dotted[dotted.length - 1]
    } else {
      filter[key] = dotted[dotted.length - 1]
    }
  }

  const mergedFields = parseFields(searchParams.getAll('fields'))

  const sort = searchParams.get('sort') ?? undefined
  const parsedSort = parseSort(sort)
  const limitRaw = searchParams.get('limit')
  const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number(limitRaw) : undefined
  assertKnownFilters(filter)

  return {
    query: searchParams.get('query')?.trim() || undefined,
    filter,
    sort: sort || undefined,
    sortBy: parsedSort.sortBy,
    sortOrder: parsedSort.sortOrder,
    fields: mergedFields,
    limit: limit && limit > 0 ? Math.min(limit, 100) : undefined,
    cursor: searchParams.get('cursor')?.trim() || undefined,
  }
}

export function parseListQueryFromArgs(args: Record<string, unknown> | null | undefined): ParsedListQuery {
  const input = args ?? {}
  const sort = typeof input.sort === 'string' ? input.sort : undefined
  const parsedSort = parseSort(sort)
  const limit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : undefined
  const filter = parseFilterValue(input.filter)
  assertKnownFilters(filter)
  return {
    query: typeof input.query === 'string' && input.query.trim() ? input.query.trim() : undefined,
    filter,
    sort,
    sortBy: parsedSort.sortBy,
    sortOrder: parsedSort.sortOrder,
    fields: parseFields(input.fields as string | string[] | undefined),
    limit: limit && limit > 0 ? Math.min(limit, 100) : undefined,
    cursor: typeof input.cursor === 'string' && input.cursor.trim() ? input.cursor.trim() : undefined,
  }
}

export function appendListQueryParams(
  params: URLSearchParams,
  input: {
    query?: string
    filter?: ListFilter
    sort?: string
    fields?: string | string[]
    limit?: number
    cursor?: string
  },
): void {
  if (input.query) params.set('query', input.query)
  if (input.filter && Object.keys(input.filter).length > 0) {
    params.set('filter', JSON.stringify(input.filter))
  }
  if (input.sort) params.set('sort', input.sort)
  const fields = parseFields(input.fields)
  if (fields.length > 0) params.set('fields', fields.join(','))
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  if (input.cursor) params.set('cursor', input.cursor)
}

export function normalizeHasPr(value?: string | null): HasPrValue | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  return (HAS_PR_VALUES as readonly string[]).includes(normalized)
    ? (normalized as HasPrValue)
    : null
}

export function hasPrWhere(hasPr?: string | null): Record<string, unknown> | null {
  const value = normalizeHasPr(hasPr)
  if (!value) return null
  if (value === 'true' || value === 'yes') return { pullRequests: { some: {} } }
  if (value === 'false' || value === 'no' || value === 'none') {
    return { pullRequests: { none: {} } }
  }
  if (value === 'failing') {
    return { pullRequests: { some: { checkState: 'failing' } } }
  }
  if (value === 'red' || value === 'checks_red') {
    return {
      pullRequests: {
        some: {
          OR: [{ checkState: 'failing' }, { lifecycle: 'closed' }],
        },
      },
    }
  }
  if (value === 'green' || value === 'passing') {
    return { pullRequests: { some: { checkState: 'passing' } } }
  }
  if (value === 'open') return { pullRequests: { some: { lifecycle: 'open' } } }
  if (value === 'merged') return { pullRequests: { some: { lifecycle: 'merged' } } }
  return null
}

function canonicalFieldName(field: string): string {
  return field.replace(/_/g, '').toLowerCase()
}

function readAliased(row: Record<string, unknown>, field: string): unknown {
  if (field in row) return row[field]
  const canonical = canonicalFieldName(field)
  const key = Object.keys(row).find((candidate) => canonicalFieldName(candidate) === canonical)
  return key === undefined ? undefined : row[key]
}

export function readProjectionField(row: Record<string, unknown>, field: string): unknown {
  if (field === 'url') {
    if (typeof row.url === 'string') return row.url
    const link = row.link
    if (link && typeof link === 'object' && 'url' in link) {
      return (link as { url?: unknown }).url
    }
    return undefined
  }
  if (field.includes('.')) {
    return field.split('.').reduce<unknown>((current, part) => {
      if (!current || typeof current !== 'object') return undefined
      return readAliased(current as Record<string, unknown>, part)
    }, row)
  }
  return readAliased(row, field)
}

export function projectedListEnvelope<T>(
  items: T[],
  extras: { total?: number; limit?: number; nextCursor?: string | null },
): {
  success: true
  tasks: T[]
  total: number
  limit: number
  nextCursor: string | null
} {
  return {
    success: true,
    tasks: items,
    total: extras.total ?? items.length,
    limit: extras.limit ?? items.length,
    nextCursor: extras.nextCursor ?? null,
  }
}

export function unknownProjectionFields(
  fields: string[],
  allowed: readonly string[],
): string[] {
  const roots = new Set(allowed.map(canonicalFieldName))
  return fields.filter((field) => !roots.has(canonicalFieldName(field.split('.')[0])))
}

export function assertKnownProjectionFields(
  fields: string[],
  allowed: readonly string[],
  hint?: string,
): void {
  const unknown = unknownProjectionFields(fields, allowed)
  if (unknown.length === 0) return
  const message = `fields must be a comma-separated subset of: ${allowed.join(', ')} (not known: ${unknown.join(', ')})`
  throw new ListQueryParseError(hint ? `${message}. ${hint}` : message)
}

export function projectRows<T extends object>(
  rows: T[],
  fields: string[],
): T[] {
  if (fields.length === 0) return rows
  return rows.map((row) => {
    const projected: Record<string, unknown> = {}
    for (const field of fields) {
      const value = readProjectionField(row as Record<string, unknown>, field)
      if (value !== undefined) projected[field] = value
    }
    return projected as T
  })
}

function stringifySearchable(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function compareSortValues(left: unknown, right: unknown): number {
  const leftNumber = asFiniteNumber(left)
  const rightNumber = asFiniteNumber(right)
  if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber
  const a = stringifySearchable(left)
  const b = stringifySearchable(right)
  return a < b ? -1 : a > b ? 1 : 0
}

export const COLLECTION_FILTER_KEYS = ['status', 'section', 'updated_since'] as const satisfies readonly ListFilterKey[]

export type CollectionQueryResult<T> = { items: T[]; total: number; nextCursor: string | null }

export function applyCollectionQuery<T extends object>(
  items: T[],
  listQuery: ParsedListQuery,
  options: { searchFields: string[]; idField?: string } = { searchFields: [] },
): CollectionQueryResult<T> {
  const idField = options.idField ?? 'id'
  let filtered = items.slice()

  if (listQuery.query) {
    const needle = listQuery.query.toLowerCase()
    filtered = filtered.filter((item) =>
      options.searchFields.some((field) =>
        stringifySearchable((item as Record<string, unknown>)[field]).toLowerCase().includes(needle),
      ),
    )
  }

  if (listQuery.filter.status) {
    const status = normalizeTaskStatus(listQuery.filter.status) ?? listQuery.filter.status
    filtered = filtered.filter((item) => {
      const raw = String((item as Record<string, unknown>).status ?? '')
      const itemStatus = normalizeTaskStatus(raw) ?? raw
      return itemStatus === status
    })
  }
  if (listQuery.filter.section) {
    const section = listQuery.filter.section.toLowerCase()
    filtered = filtered.filter((item) => {
      const value = (item as Record<string, unknown>).section
        ?? (item as Record<string, unknown>).section_title
        ?? (item as Record<string, unknown>).title
      return String(value ?? '').toLowerCase() === section
    })
  }
  if (listQuery.filter.updated_since) {
    const since = Date.parse(listQuery.filter.updated_since)
    if (!Number.isNaN(since)) {
      filtered = filtered.filter((item) => {
        const raw = (item as Record<string, unknown>).updatedAt
          ?? (item as Record<string, unknown>).createdAt
        const time = typeof raw === 'string' || raw instanceof Date ? Date.parse(String(raw)) : NaN
        return !Number.isNaN(time) && time >= since
      })
    }
  }

  if (listQuery.sortBy) {
    const dir = listQuery.sortOrder === 'desc' ? -1 : 1
    const key = listQuery.sortBy
    filtered.sort((left, right) => {
      return (
        compareSortValues(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ) * dir
      )
    })
  }

  const total = filtered.length
  if (listQuery.cursor) {
    const index = filtered.findIndex(
      (item) => String((item as Record<string, unknown>)[idField]) === listQuery.cursor,
    )
    if (index < 0) {
      throw new ListQueryParseError('cursor must be a previous nextCursor value')
    }
    filtered = filtered.slice(index + 1)
  }

  const limit = listQuery.limit ?? filtered.length
  const page = filtered.slice(0, limit)
  const nextCursor =
    page.length === limit && filtered.length > limit
      ? String((page[page.length - 1] as Record<string, unknown>)[idField] ?? '')
      : null

  return {
    items: projectRows(page, listQuery.fields),
    total,
    nextCursor: nextCursor || null,
  }
}

export function taskUrlFromListItem(task: {
  ticketNumber?: string | null
  projectId?: Project['id'] | null
  uniqueIndex?: number | null
  url?: string
}): string | undefined {
  if (task.url) return task.url
  const uniqueIndex =
    task.uniqueIndex ??
    (task.ticketNumber ? Number(String(task.ticketNumber).split('-').pop()) : NaN)
  if (!task.projectId || !Number.isFinite(uniqueIndex) || uniqueIndex <= 0) return undefined
  return `https://app.hypertask.ai/detail/project-${task.projectId}/${uniqueIndex}`
}

export type TaskLinkInfo = {
  url: string
  format: string
  example: string
}

export function taskLinkFromListItem(task: {
  ticketNumber?: string | null
  projectId?: Project['id'] | null
  uniqueIndex?: number | null
}): TaskLinkInfo | undefined {
  const url = taskUrlFromListItem(task)
  if (!url || !task.projectId) return undefined
  return {
    url,
    format: 'https://app.hypertask.ai/detail/project-{projectId}/{uniqueIndex}',
    example: url,
  }
}

export function withTaskPresentation<T extends {
  ticketNumber?: string | null
  projectId?: Project['id'] | null
  uniqueIndex?: number | null
  url?: string
  link?: TaskLinkInfo
}>(task: T): T & { url?: string; link?: TaskLinkInfo } {
  const url = taskUrlFromListItem(task)
  const link = taskLinkFromListItem(task)
  return {
    ...task,
    ...(url ? { url } : {}),
    ...(link ? { link } : {}),
  }
}
