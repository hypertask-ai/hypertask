import type { CommentId, ProjectId, SectionId } from "@/lib/ids";
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import type { McpAgentSummary } from '@/lib/mcp/agents'
import { mapVisibleMcpAgent, mcpVisibleAgentSelect } from '@/lib/mcp/agents'
import { searchTaskDescription } from '@/lib/mcp/tasks/searchDescription'
import prisma from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { turbopufferSearchTaskIds } from '@/utils/controllers/search/document'
import { findReusedKeyCollisions, findTaskByIdentifier, type ReusedTicketKeyCollision, TaskIdentifierAmbiguityError, TICKET_KEY_PATTERN } from '@/lib/mcp/tasks/resolveTask'
import { previousTicketNumbersFor, withPreviousTicketNumbers } from '@/lib/mcp/tasks/previousTicketNumbers'
import { MAX_SEARCH_OPERATOR_CLAUSES, searchOperatorClauseCount } from '@/lib/search/operators'
import { parseSearchWithChipNames } from '@/lib/search/serverOperators'
import { rankedSearchWhere } from '@/lib/search/rankedWhere'
import {
  ASSIGNED_TO_FILTER_MESSAGE,
  hasPrWhere,
  normalizeTaskStatus,
  parseTaskStatusParam,
  parseAssigneeFilter,
  parseNumericCursor,
  parseSectionNot,
  parseUpdatedSince,
  resolveListLimit,
  TASK_SEARCH_SORT_FIELDS,
  withTaskPresentation,
} from '@/lib/mcp/listQuery'
import { readListQuery } from '@/lib/mcp/readListQuery'
import { strictBooleanParam, strictLimitParam } from '@/lib/mcp/registry/list-params'
import { projectTaskRows, rejectUnknownTaskFields } from '@/lib/mcp/operations/tasks/queryHelpers'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { parsePriorityFilter } from '@/lib/mcp/priorityFilter'
import { refuseField } from '@/lib/mcp/routeQuery'
import { TASK_SEARCH_FIELDS } from '@/lib/mcp/tasks/readFields'
import { findIdParamOutOfRange, idOutOfRangeMessage, parseSectionFilter } from '@/lib/mcp/listParams'

const SEARCH_CANDIDATE_CAP = 100
const PRIORITY_NAMES = ['None', 'Urgent', 'High', 'Medium', 'Low'] as const

type SearchSortField = (typeof TASK_SEARCH_SORT_FIELDS)[number]

export interface TaskSearchItem {
  id: number
  ticketNumber?: string
  previousTicketNumbers?: string[]
  uniqueIndex?: number
  title: string
  description: string
  boardId: number
  boardTitle: string
  projectId: ProjectId | number
  section: string
  dueDate?: string
  createdAt: string
  commentId?: CommentId | number
  commentText?: string
  commentCreatedAt?: string
  agent?: McpAgentSummary
  url?: string
  link?: {
    url: string
    format: string
    example: string
  }
}

export interface SearchTasksResponse {
  success: boolean
  tasks: TaskSearchItem[]
  total: number
  partial?: boolean
  reusedKeyCollisions?: ReusedTicketKeyCollision[]
  boardId?: number
  nextCursor?: string | null
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized. Invalid or missing authentication token.'
        },
        { status: 401 }
      )
    }
    const user = ctx.user;
    const searchParams = request.nextUrl.searchParams

    const parsedListQuery = readListQuery(searchParams)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const unknownFields = rejectUnknownTaskFields(listQuery?.fields ?? [], TASK_SEARCH_FIELDS, request)
    if (unknownFields) return unknownFields
    const excludedSections = parseSectionNot(listQuery?.filter.section_not)
    let sectionNotEnabled = false
    if (excludedSections.length > 0) {
      sectionNotEnabled = true
    }
    if (sectionNotEnabled && (listQuery?.filter.section || searchParams.get('section') || searchParams.get('section_id'))) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'filter.section_not cannot be combined with filter.section, section, or section_id' },
        { status: 400 },
      )
    }
    const query = searchParams.get('q') ?? searchParams.get('query') ?? listQuery?.query
    const boardId = searchParams.get('board_id') ? parseInt(searchParams.get('board_id')!) : null
    const projectId = searchParams.get('project_id') ? parseInt(searchParams.get('project_id')!) : null
    let assignedTo = searchParams.get('assigned_to') || undefined
    const priorityFilter = parsePriorityFilter(searchParams.getAll('priority'))
    if (!priorityFilter) return refuseField('priority', `priority must be one of ${PRIORITY_NAMES.join(', ')}`, request, PRIORITY_NAMES)
    const sectionIdParam = parsePositiveInt32(searchParams.get('section_id') || null, 'section_id')
    if (!sectionIdParam.ok) return refuseField('section_id', sectionIdParam.message, request)
    const sectionFilter = parseSectionFilter(searchParams.get('section'))
    let sectionId = sectionFilter.sectionId
    let section = sectionFilter.section
    const dueDateParam = strictBooleanParam('has_due_date').safeParse(searchParams.get('has_due_date'))
    if (!dueDateParam.success) return refuseField('has_due_date', dueDateParam.error.issues[0].message, request, [true, false])
    const hasDueDate = dueDateParam.data
    const statusParam = parseTaskStatusParam(searchParams.get('status'), ['Normal', 'Archive'])
    if (!statusParam) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'status must be open, Normal, or Archive' },
        { status: 400 },
      )
    }
    let status = statusParam
    const parsedLimit = strictLimitParam(10, 50, 50).safeParse(searchParams.get('limit'))
    if (!parsedLimit.success) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: parsedLimit.error.issues[0].message },
        { status: 400 },
      )
    }
    let limit = parsedLimit.data
    if (listQuery?.filter.section) {
      const filterSection = parseSectionFilter(listQuery.filter.section)
      sectionId = filterSection.sectionId
      section = filterSection.section
    }
    sectionId = (sectionIdParam.value as SectionId | null) ?? sectionId
    let assigneeFromFilter = false
    if (listQuery?.filter.assignee !== undefined) {
      assignedTo = String(listQuery.filter.assignee)
      assigneeFromFilter = true
    }
    if (listQuery?.filter.status) {
      const normalizedStatus = normalizeTaskStatus(listQuery.filter.status)
      if (!normalizedStatus || normalizedStatus === 'Deleted') {
        return NextResponse.json(
          {
            success: false,
            error: 'Validation error',
            message: 'filter.status must be open, Normal, or Archive',
          },
          { status: 400 },
        )
      }
      status = normalizedStatus
    }
    if (listQuery) limit = resolveListLimit(listQuery, limit, 50)
    const labelsParam = listQuery?.filter.label
      ? Array.isArray(listQuery.filter.label)
        ? listQuery.filter.label
        : [listQuery.filter.label]
      : []
    const updatedSince = listQuery?.filter.updated_since
    const cursorId = listQuery?.cursor ? parseNumericCursor(listQuery.cursor) : null
    if (listQuery?.cursor && cursorId === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'cursor must be a previous nextCursor value',
        },
        { status: 400 },
      )
    }
    const sortField = listQuery?.sortBy
    if (sortField && !TASK_SEARCH_SORT_FIELDS.includes(sortField as SearchSortField)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: `sort must be one of ${TASK_SEARCH_SORT_FIELDS.join(', ')}`,
          details: {
            field: 'sort',
            code: 'invalid_value',
            allowed_values: [...TASK_SEARCH_SORT_FIELDS],
          },
        },
        { status: 400 },
      )
    }
    const sortOrder = listQuery?.sortOrder ?? 'asc'

    if (!query || query.length > 200) {
      return NextResponse.json(
        {
          success: false,
          error: 'Search query is required and must be 200 characters or less'
        },
        { status: 400 }
      )
    }

    if (searchOperatorClauseCount(query) > MAX_SEARCH_OPERATOR_CLAUSES) {
      return NextResponse.json({ success: false, error: 'Search query exceeds the operator limit' }, { status: 400 })
    }

    const accessibleProjects = await prisma.project.findMany({
      where: {
        status: 'Normal',
        ...getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
      },
      select: { id: true }
    })
    const accessibleProjectIds = accessibleProjects.map(p => p.id)

    if (accessibleProjectIds.length === 0) {
      return NextResponse.json({
        success: true,
        tasks: [],
        total: 0
      })
    }

    const where: any = {
      projectId: { in: accessibleProjectIds },
      ...(ctx.agentId || ctx.teamScope != null ? { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } : {}),
      status
    }

    const targetProjectId = projectId ?? boardId
    if (targetProjectId != null) {
      if (accessibleProjectIds.includes(targetProjectId)) {
        where.projectId = targetProjectId
      } else {
        return NextResponse.json({
          success: false,
          error: 'Project not found or access denied'
        }, { status: 403 })
      }
    }

    const sectionIdOutOfRange = findIdParamOutOfRange({ section: sectionId })
    if (sectionIdOutOfRange) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: idOutOfRangeMessage(sectionIdOutOfRange) },
        { status: 400 },
      )
    }

    if (sectionId !== undefined) {
      where.sectionId = sectionId
    }
    if (section) {
      where.section = section
    } else if (sectionNotEnabled) {
      where.section = { notIn: excludedSections, mode: 'insensitive' }
    }
    if (labelsParam.length > 0) {
      where.taskLabels = {
        some: {
          label: { value: { in: labelsParam } },
        },
      }
    }
    if (updatedSince) {
      const since = parseUpdatedSince(updatedSince)
      if (!since) {
        return NextResponse.json(
          {
            success: false,
            error: 'Validation error',
            message: 'filter.updated_since must be an ISO datetime',
          },
          { status: 400 },
        )
      }
      where.updatedAt = { gte: since }
    }
    if (listQuery?.filter.has_pr) {
      const prWhere = hasPrWhere(listQuery.filter.has_pr)
      if (!prWhere) {
        return NextResponse.json(
          {
            success: false,
            error: 'Validation error',
            message: 'filter.has_pr must be red, failing, true, false, open, green, or merged',
          },
          { status: 400 },
        )
      }
      Object.assign(where, prWhere)
    }

    if (assignedTo) {
      const assignee = parseAssigneeFilter(assignedTo)
      if (!assignee.ok) {
        return NextResponse.json(
          { success: false, error: 'Validation error', message: assigneeFromFilter ? assignee.error : ASSIGNED_TO_FILTER_MESSAGE },
          { status: 400 },
        )
      } else if (assignee.kind === 'ids') {
        where.assignees = { some: { userId: { in: assignee.userIds }, ...({ agentId: null }) } }
      } else if (assignee.kind === 'me') {
        const agentMe = ctx.agentId
        where.assignees = agentMe
          ? { some: { agentId: ctx.agentId } }
          : { some: { userId: user.id, ...({ agentId: null }) } }
      } else {
        where.assignees = { none: {} }
      }
    }

    if (priorityFilter.length > 0) {
      const byIndex = { priority: { priority_index: { in: priorityFilter } } }
      where.AND = [priorityFilter.includes(0) ? { OR: [byIndex, { priority: { is: null } }] } : byIndex]
    }

    if (hasDueDate !== undefined) {
      if (hasDueDate) {
        where.dueDate = { not: null }
      } else {
        where.dueDate = null
      }
    }

    const extraFilters = Boolean(
      section ||
        sectionId !== undefined ||
        sectionNotEnabled ||
        labelsParam.length > 0 ||
        updatedSince ||
        listQuery?.filter.has_pr ||
        listQuery?.filter.assignee !== undefined,
    )
    const searchTaskSelect = {
      id: true,
      ticketNumber: true,
      uniqueIndex: true,
      title: true,
      description: true,
      ...({ description_: { select: { content: true } } }),
      section: true,
      projectId: true,
      project: {
        select: {
          id: true,
          title: true,
        },
      },
      dueDate: true,
      createdAt: true,
      updatedAt: true,
      agent: {
        select: mcpVisibleAgentSelect(user.id),
      },
    }
    let operatorResult: Awaited<ReturnType<typeof legacySearch>> | null = null
    let partial = false
    let commentById: Awaited<ReturnType<typeof rankedSearchWhere>>['commentById'] | undefined

    const personProjectIds = targetProjectId != null ? [targetProjectId] : accessibleProjectIds
    const parsedQuery = await parseSearchWithChipNames(query, accessibleProjectIds, personProjectIds, true)
    const parsed = Object.keys(parsedQuery.filters).length ? parsedQuery : null
    const lookupKey = (parsed ? parsed.text : query).trim()
    let aliasMatch: { id: number; projectId: ProjectId | number } | null = null
    if (TICKET_KEY_PATTERN?.test(lookupKey) && typeof findTaskByIdentifier === 'function') {
      try {
        const resolved = await findTaskByIdentifier(user, { ticket_number: lookupKey, ...(targetProjectId != null ? { project_id: targetProjectId } : {}) }, ctx.agentId, undefined, ctx.teamScope)
        if (resolved && accessibleProjectIds.includes(resolved.projectId)) aliasMatch = resolved
      } catch (error) { if (!(error instanceof TaskIdentifierAmbiguityError)) throw error }
    }
    const aliasOffBoard = aliasMatch && targetProjectId != null && aliasMatch.projectId !== targetProjectId
      ? { taskId: aliasMatch.id, projectId: aliasMatch.projectId, targetProjectId }
      : null
    const aliasOffBoardScope = aliasOffBoard ? { OR: [{ projectId: aliasOffBoard.targetProjectId }, { id: aliasOffBoard.taskId }] } : null
    const withAliasBoardScope = (and: Prisma.TaskWhereInput[] | Prisma.TaskWhereInput | undefined) => aliasOffBoardScope
      ? [...(and == null ? [] : Array.isArray(and) ? and : [and]), aliasOffBoardScope]
      : and
    if (aliasOffBoard) where.projectId = { in: [aliasOffBoard.targetProjectId, aliasOffBoard.projectId] }
    const aliasScopedWhere = aliasOffBoardScope ? { ...where, AND: withAliasBoardScope(where.AND) } : where
    if (parsed) {
      const filtered = await rankedSearchWhere(parsed, accessibleProjectIds, status, limit,
        { ...aliasScopedWhere, ...(parsed.filters.is ? { status: undefined } : {}) }, cursorId, true,
        sortField ? [{ [sortField]: sortOrder }, { id: 'asc' }] : undefined,
        Boolean(parsed.filters.assignee?.length))
      if (aliasMatch && !filtered.rankedIds.includes(aliasMatch.id)) filtered.rankedIds.unshift(aliasMatch.id)
      commentById = filtered.commentById
      const rankedResults = Boolean(parsed.text || filtered.commentMode)
      partial = parsed.text ? filtered.partial : false
      where.AND = withAliasBoardScope(where.AND ? [...where.AND, ...[filtered.where.AND ?? []].flat()] : filtered.where.AND)
      if (parsed.filters.is) where.status = filtered.where.status
      if (rankedResults && !filtered.paged) where.id = { in: filtered.rankedIds }
      const rankedIds = filtered.rankedIds
      const rankedCursor = cursorId ? rankedIds.indexOf(cursorId) : -1
      if (rankedResults && cursorId && !sortField && (filtered.paged ? !filtered.cursorValid : rankedCursor < 0)) {
        return NextResponse.json({ success: false, error: 'Validation error', message: 'cursor must be a previous nextCursor value' }, { status: 400 })
      }
      const primaryIds = filtered.paged ? rankedIds : cursorId && rankedCursor < 0 ? [] : rankedIds.slice(rankedCursor + 1, rankedCursor + 1 + limit)
      const [total, operatorTasks] = await Promise.all([
        prisma.task.count({ where }),
        prisma.task.findMany({
          relationLoadStrategy: 'join',
          where: filtered.paged || rankedResults && !sortField ? { ...where, id: { in: primaryIds } } : where,
          select: searchTaskSelect,
          ...(!rankedResults || sortField ? { orderBy: sortField
            ? [{ [sortField]: sortOrder }, { id: 'asc' as const }]
            : [{ updatedAt: 'desc' as const }, { id: 'asc' as const }] } : {}),
          ...(filtered.paged || rankedResults && !sortField ? {} : {
            take: limit,
            skip: cursorId ? 1 : 0,
            ...(cursorId ? { cursor: { id: cursorId } } : {}),
          }),
        }),
      ])
      const orderedTasks = sortField ? operatorTasks : operatorTasks
        .toSorted((a, b) => rankedIds.indexOf(a.id) - rankedIds.indexOf(b.id)).slice(0, limit)
      operatorResult = { orderedTasks, total }
    }
    async function legacySearch(query: string) {
    if (aliasOffBoardScope) where.AND = withAliasBoardScope(where.AND)
    const foundIds = await turbopufferSearchTaskIds({
      searchQuery: query,
      projectIds: accessibleProjectIds,
      status,
      projectId: targetProjectId ?? undefined,
      perPage: SEARCH_CANDIDATE_CAP + 1,
    })
    const rawTurbopufferIds = foundIds.slice(0, SEARCH_CANDIDATE_CAP)
    const turbopufferIds =
      aliasMatch && !rawTurbopufferIds.includes(aliasMatch.id)
        ? [aliasMatch.id, ...rawTurbopufferIds]
        : rawTurbopufferIds
    const useTurbopufferWindow =
      turbopufferIds.length > 0 && !extraFilters && !sortField

    if (useTurbopufferWindow) {
      partial = foundIds.length > SEARCH_CANDIDATE_CAP
      where.id = { in: turbopufferIds }
    } else {
      where.OR = [
        { title: { contains: query, mode: 'insensitive' } },
        { description: { contains: query, mode: 'insensitive' } },
        { ticketNumber: { contains: query, mode: 'insensitive' } },
        ...(aliasMatch ? [{ id: aliasMatch.id }] : []),
      ]
    }

    const countWhere = where
    const start = useTurbopufferWindow && cursorId ? turbopufferIds.indexOf(cursorId) : -1
    if (useTurbopufferWindow && cursorId && start < 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'cursor must be a previous nextCursor value',
        },
        { status: 400 },
      )
    }
    const findWhere = useTurbopufferWindow && cursorId
      ? { ...where, id: { in: turbopufferIds.slice(start + 1) } }
      : where

    const orderBy = sortField
      ? [{ [sortField]: sortOrder }, { id: 'asc' as const }]
      : useTurbopufferWindow
        ? undefined
        : [{ updatedAt: 'desc' as const }, { id: 'asc' as const }]

    const [total, tasks] = await Promise.all([
      prisma.task.count({ where: countWhere }),
      prisma.task.findMany({
        relationLoadStrategy: 'join',
        where: findWhere,
        select: searchTaskSelect,
        ...(orderBy ? { orderBy } : {}),
        ...(useTurbopufferWindow
          ? {}
          : {
              take: limit,
              skip: cursorId ? 1 : 0,
              ...(cursorId ? { cursor: { id: cursorId } } : {}),
            }),
      }),
    ])

    const orderedTasks = useTurbopufferWindow
      ? turbopufferIds
          .map((id) => tasks.find((task) => task.id === id))
          .filter((task): task is NonNullable<typeof task> => task != null)
          .slice(0, limit)
      : tasks

    return { orderedTasks, total }
    }

    const searchResult = operatorResult ?? await legacySearch(query)
    if (searchResult instanceof NextResponse) return searchResult
    const { orderedTasks, total } = searchResult

    const nextCursor =
      orderedTasks.length === limit
        ? String(orderedTasks[orderedTasks.length - 1]?.id ?? '')
        : null

    const [previousTicketNumbers, reusedKeyCollisions] = await Promise.all([
      previousTicketNumbersFor(user.id, orderedTasks),
      aliasMatch && typeof findReusedKeyCollisions === 'function'
        ? findReusedKeyCollisions(user, orderedTasks, { ticketNumbers: [lookupKey], projectId: targetProjectId }, ctx.agentId, undefined, ctx.teamScope)
        : Promise.resolve([]),
    ])
    const taskList: TaskSearchItem[] = orderedTasks.map(task => {
      recordAgentBoardScopeMiss(task.projectId, "read");
      const agent = mapVisibleMcpAgent(task.agent, user.id, task.projectId)
      const comment = commentById?.get(task.id)
      const item: TaskSearchItem = {
        id: task.id,
        ticketNumber: task.ticketNumber || undefined,
        title: task.title,
        description: searchTaskDescription(task, true),
        boardId: task.projectId,
        boardTitle: task.project.title || '',
        projectId: task.projectId,
        section: task.section,
        dueDate: task.dueDate?.toISOString() || undefined,
        createdAt: task.createdAt.toISOString(),
        ...(agent ? { agent } : {}),
        ...(comment?.createdAt ? { commentId: Number(comment.id), commentText: comment.commentText, commentCreatedAt: new Date(comment.createdAt).toISOString() } : {}),
      }
      return withTaskPresentation(withPreviousTicketNumbers({ ...item, uniqueIndex: task.uniqueIndex }, previousTicketNumbers))
    })

    const response: SearchTasksResponse = {
      success: true,
      tasks: projectTaskRows(taskList, listQuery?.fields ?? []),
      total,
      ...(partial ? { partial: true } : {}),
      ...(reusedKeyCollisions.length ? { reusedKeyCollisions } : {}),
      boardId: boardId || projectId || undefined,
      nextCursor: nextCursor || null,
    }

    return NextResponse.json(response)
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error'
      },
      { status: 500 }
    )
  }

  })(request)
}
