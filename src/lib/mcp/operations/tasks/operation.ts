import type { CommentId, ProjectId, SectionId, UserId } from "@/lib/ids";
import { userIdSchema } from "@/lib/identity";
import { agentScopeEnforced, recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { stripForeignTaskRelations } from "@/lib/tasks/sameBoardRelations";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, mcpRouteUnauthorizedResponse as mcpUnauthorizedResponse } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'

import { blockedByRelationsInclude, getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { attachOpenBlockingTasks, type TaskWithBlockingRelations } from '@/utils/controllers/tasks/attachOpenBlockingTasks'
import { mapOpenBlockingTasksForRead } from '@/lib/blockingTasks'
import type { McpAgentSummary } from '@/lib/mcp/agents'
import { mapVisibleMcpAgent, mcpVisibleAgentSelect } from '@/lib/mcp/agents'
import { accessibleAgentWhere } from '@/lib/agents/visibility'
import { scrubStoredTaskSummary } from '@/lib/tasks/redactWaitingActivities'
import type { McpTaskAssignee } from '@/lib/mcp/tasks/types'
import {
  mapMcpTaskLabel,
  mapTaskAssignee,
  mapTaskDescriptionContent,
  mapTaskToMcpGetResponse,
  mcpTaskLabelSelect,
  taskMcpGetInclude,
} from '@/lib/mcp/tasks/mappers'
import { userCommentCountsByTaskId } from '@/utils/controllers/tasks/userCommentCounts'
import { refreshTaskPullRequests } from '@/lib/pullRequests/taskPullRequests'
import { findReusedKeyCollisions, findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { decodeCursor, encodeCursor } from '@/lib/mcp/pagination/cursor'
import { anyStatusMarker } from '@/lib/db/softDeleteReads'
import prisma from '@/lib/prisma'
import { previousTicketNumbersFor, withPreviousTicketNumbers } from '@/lib/mcp/tasks/previousTicketNumbers'
import {
  ASSIGNED_TO_FILTER_MESSAGE,
  hasPrWhere,
  normalizeTaskStatus,
  parseTaskStatusParam,
  parseAssigneeFilter,
  parseFields,
  parseNumericCursor,
  parseSectionNot,
  resolveListLimit,
  withTaskPresentation,
} from '@/lib/mcp/listQuery'
import { readListQuery } from '@/lib/mcp/readListQuery'
import { TASK_DETAIL_FIELDS, TASK_LIST_FIELDS } from '@/lib/mcp/tasks/readFields'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { tasksListOperation, type ListTasksResponse } from '@/lib/mcp/registry/tasks-list'
import { rejectUnknownQueryParams } from '@/lib/mcp/registry/unknown-query-params'
import { parsePriorityFilter } from '@/lib/mcp/priorityFilter'
import { findIdParamOutOfRange, findParamWithNulByte, idOutOfRangeMessage, parseSectionFilter, parseSortOrderParam } from '@/lib/mcp/listParams'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { isDoneColumn } from '@/lib/doneColumns'
import { columnRole } from '@/lib/mcp/boards/columnRole'
import { loadDoneTitlesByProject } from '@/utils/controllers/notifications/inboxZero'
import {
  buildDueDateFilter,
  buildLabelFilter,
  buildPresenceFilter,
  buildTaskOrderBy,
  findInvalidDateParam,
  parseNonNegativeIntegerParam,
  parsePositiveIntegerParam,
  parseTaskIdList,
  projectTaskRows,
  rejectUnknownTaskFields,
  validationError,
  withAttachmentDownloadHints,
} from './queryHelpers'

export { attachmentDownloadHint, withAttachmentDownloadHints } from "./queryHelpers";

const mcpDoneNameFallback = (title: string) => columnRole(title) === 'done'

export interface ParentTaskSummary {
  id: number
  ticketNumber?: string
  title: string
  uniqueIndex: number
}

export interface TaskListItem {
  id: number
  blockerCommentId?: CommentId | number | null
  waitingOnUserId?: UserId | number | null
  ticketNumber?: string
  previousTicketNumbers?: string[]
  title: string
  description: string
  section: string
  sectionId?: SectionId | number
  sectionIsDone: boolean
  boardId: number
  boardTitle: string
  parent_id?: number
  parent_task?: ParentTaskSummary
  sub_tasks: ParentTaskSummary[]
  projectId: ProjectId | number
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

export type { ListTasksResponse }

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return await mcpUnauthorizedResponse(request)
    }
    const user = ctx.user;
    const searchParams = request.nextUrl.searchParams
    const query = Object.fromEntries(searchParams)
    console.log('[MCP] tasks', {
      user: { id: user.id, email: user.email },
      query,
    })

    const paramWithNulByte = findParamWithNulByte(searchParams)
    if (paramWithNulByte !== null) return validationError(`${paramWithNulByte} must not contain a NUL character`)
    const unknownParam = rejectUnknownQueryParams(searchParams, tasksListOperation.queryKeys, request, tasksListOperation.queryAliases)
    if (unknownParam) return unknownParam

    const projectIdResult = parsePositiveIntegerParam(
      searchParams,
      'project_id',
      ['projectId', 'project'],
    )
    if (!projectIdResult.ok) return projectIdResult.response

    const boardIdResult = parsePositiveIntegerParam(searchParams, 'board_id', ['boardId'])
    if (!boardIdResult.ok) return boardIdResult.response

    const limitResult = parsePositiveIntegerParam(searchParams, 'limit')
    if (!limitResult.ok) return limitResult.response

    const offsetResult = parseNonNegativeIntegerParam(searchParams, 'offset', 0)
    if (!offsetResult.ok) return offsetResult.response

    const cursorParam = searchParams.get('cursor')
    const cursorId = cursorParam
      ? decodeCursor(cursorParam) ?? parseNumericCursor(cursorParam)
      : null
    if (cursorParam && cursorId === null) {
      return NextResponse.json(
        { success: false, error: 'cursor must be a valid task cursor' },
        { status: 400 }
      )
    }
    const usesCursor = cursorParam !== null

    const taskIdsResult = parseTaskIdList(searchParams.get('task_id'))
    if (!taskIdsResult.ok) return validationError(taskIdsResult.message)
    const taskIds = taskIdsResult.value
    const ticketNumberParam = searchParams.get('ticket_number')
    const ticketNumbers = ticketNumberParam ? ticketNumberParam.split(',').map(t => t.trim()).filter(t => t.length > 0) : null
    const uniqueIndexResult = parsePositiveInt32(searchParams.get('unique_index') || null, 'unique_index')
    if (!uniqueIndexResult.ok) return validationError(uniqueIndexResult.message)
    const uniqueIndex = uniqueIndexResult.value
    const projectIdForLookup = projectIdResult.value
    const lookupIdOutOfRange = findIdParamOutOfRange({ project_id: projectIdForLookup, board_id: boardIdResult.value, cursor: cursorId })
    if (lookupIdOutOfRange) return validationError(idOutOfRangeMessage(lookupIdOutOfRange))

    const methodCount = [!!taskIds, !!ticketNumbers, !!uniqueIndex].filter(Boolean).length
    if (methodCount === 0) {
    } else if (methodCount > 1) {
      console.warn('[MCP] tasks', {
        reason: 'multiple_identification_methods',
        user: { id: user.id, email: user.email },
        query,
      })
      return NextResponse.json(
        {
          success: false,
          error: 'Cannot provide multiple identification methods. Use either task_id, ticket_number, or (project_id + unique_index)'
        },
        { status: 400 }
      )
    } else if (uniqueIndex && !projectIdForLookup) {
      console.warn('[MCP] tasks', {
        reason: 'project_id_required_with_unique_index',
        user: { id: user.id, email: user.email },
        query,
      })
      return NextResponse.json(
        {
          success: false,
          error: 'project_id is required when using unique_index'
        },
        { status: 400 }
      )
    }

    const requestedFields = searchParams.has('fields') ? parseFields(searchParams.getAll('fields')) : []
    const unknownFields = rejectUnknownTaskFields(requestedFields, methodCount > 0 ? TASK_DETAIL_FIELDS : TASK_LIST_FIELDS, request)
    if (unknownFields) return unknownFields

    if (methodCount > 0) {
      const orConditions: any[] = []

      if (taskIds && taskIds.length > 0) {
        orConditions.push({ id: { in: taskIds } })
      }

      if (ticketNumbers && ticketNumbers.length > 0) {
        const ticketCondition: any = { ticketNumber: { in: ticketNumbers } }
        if (projectIdForLookup) {
          ticketCondition.projectId = projectIdForLookup
        }
        orConditions.push(ticketCondition)
      }

      const legacyTicketNumber = searchParams.get('ticket_number')
      if (legacyTicketNumber && !ticketNumbers) {
        const ticketCondition: any = { ticketNumber: legacyTicketNumber }
        const legacyProjectId = projectIdForLookup
        if (legacyProjectId) {
          ticketCondition.projectId = legacyProjectId
        }
        orConditions.push(ticketCondition)
      }

      if (uniqueIndex !== null && projectIdForLookup !== null) {
        orConditions.push({
          projectId: projectIdForLookup,
          uniqueIndex,
          status: { not: 'Deleted' }
        })
      }

      if (orConditions.length > 0) {
        const { getMcpSkillContext } = await import('@/lib/mcp/skills/context')
        const includeAiSummary = !ctx.agentId && !ctx.management

        const where: any = {
          OR: orConditions,
          project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope)
        }

        const include = {
          comments: {
            where: { activity: { equals: Prisma.DbNull } },
            select: { text: true },
            orderBy: { createdAt: 'desc' as const },
            take: 20,
          },
          ...taskMcpGetInclude(user.id, ctx.agentId, ctx.teamScope),
          _count: undefined,
          ...(includeAiSummary ? {
            Task_Summary: {
              take: 1,
              orderBy: { createdAt: 'desc' as const },
              select: { content: true, updatedAt: true, createdAt: true },
            },
          } : {}),
          savedContent: {
            where: { userId: ctx.agentId ? -1 : user.id, commentId: null, type: 'Private' as const },
            select: { id: true, type: true },
          },
        }
        const tasks = await prisma.task.findMany({ where, include, omit: { descriptionJson: true }, relationLoadStrategy: "join" })
        const requestedTickets = ticketNumbers ?? (legacyTicketNumber ? [legacyTicketNumber] : [])
        const missingTickets = requestedTickets.filter(number => !tasks.some(task => task.ticketNumber === number))
        const aliasTargets = await Promise.all([
          ...missingTickets.map(ticket_number => findTaskByIdentifier(
            user, { ticket_number, project_id: projectIdForLookup }, ctx.agentId, undefined, ctx.teamScope
          )),
          ...(uniqueIndex !== null && projectIdForLookup !== null && tasks.length === 0
            ? [findTaskByIdentifier(user, { unique_index: uniqueIndex, project_id: projectIdForLookup }, ctx.agentId, undefined, ctx.teamScope)]
            : []),
        ])
        const aliasIds = aliasTargets.flatMap(task => task && !tasks.some(live => live.id === task.id) ? [task.id] : [])
        if (aliasIds.length) {
          tasks.push(...await prisma.task.findMany({
            where: { id: { in: aliasIds }, status: { not: 'Deleted' }, project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
            include,
            omit: { descriptionJson: true },
            relationLoadStrategy: "join",
          }))
        }

        if (tasks.length === 0) {
          console.warn('[MCP] tasks', {
            reason: 'task_not_found_or_access_denied',
            user: { id: user.id, email: user.email },
            query,
          })
          return NextResponse.json(
            {
              success: false,
              error: 'Task not found or access denied'
            },
            { status: 404 }
          )
        }

        const [previousTicketNumbers, commentCounts, reusedKeyCollisions, refreshedPullRequests] = await Promise.all([
          previousTicketNumbersFor(user.id, tasks),
          userCommentCountsByTaskId(tasks.map(task => task.id)),
          typeof findReusedKeyCollisions === 'function' && (requestedTickets.length > 0 || (uniqueIndex !== null && projectIdForLookup !== null))
            ? findReusedKeyCollisions(user, tasks, { ticketNumbers: requestedTickets, uniqueIndex, projectId: projectIdForLookup }, ctx.agentId, undefined, ctx.teamScope)
            : Promise.resolve([]),
          Promise.all(tasks.map(task => task.pullRequests?.length ? refreshTaskPullRequests(task.id, task.pullRequests, { projectId: task.projectId, userId: user.id }) : Promise.resolve(task.pullRequests))),
        ])
        const mapTask = async (task: (typeof tasks)[number], index: number) => {
          const pullRequests = refreshedPullRequests[index]
          const detail = withAttachmentDownloadHints(mapTaskToMcpGetResponse(
            { ...task, pullRequests, _count: { comments: commentCounts.get(task.id) ?? 0 } }, user.id, ctx.agentId, ctx.teamScope,
          ), true)
          const summary = includeAiSummary ? (task as { Task_Summary?: { content: string; updatedAt: Date | null; createdAt: Date }[] }).Task_Summary?.[0] : undefined
          const [skillContext, scrubbedSummary] = await Promise.all([
            getMcpSkillContext(ctx, task.projectId, [
              detail.title, detail.description, ...(task.comments ?? []).map(comment => comment.text),
            ]),
            summary ? scrubStoredTaskSummary(summary.content, task.id, user.id, task.projectId) : Promise.resolve(undefined),
          ])
          const mapped = { ...withPreviousTicketNumbers(detail, previousTicketNumbers), skill_context: skillContext }
          if (!includeAiSummary) return mapped
          return {
            ...mapped,
            ai_summary: summary ? {
              content: scrubbedSummary ?? summary.content,
              updated_at: (summary.updatedAt ?? summary.createdAt).toISOString(),
            } : null,
          }
        }

        const projectSingleTask = (task: Record<string, unknown>) => projectTaskRows([task], requestedFields)[0]

        const collisionField = reusedKeyCollisions.length ? { reusedKeyCollisions } : {}

        if (legacyTicketNumber && !ticketNumbers && tasks.length === 1) {
          return NextResponse.json({
            success: true,
            task: projectSingleTask(await mapTask(tasks[0], 0)),
            ...collisionField,
          })
        }

        return NextResponse.json({
          success: true,
          tasks: (await Promise.all(tasks.map(mapTask))).map(projectSingleTask),
          ...collisionField,
        })
      }
    }

    const projectId = projectIdForLookup
    const boardId = boardIdResult.value

    const parsedListQuery = readListQuery(searchParams)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const excludedSections = parseSectionNot(listQuery?.filter.section_not)
    let sectionNotEnabled = false
    if (excludedSections.length > 0) {
      sectionNotEnabled = true
    }
    if (sectionNotEnabled && (listQuery?.filter.section || searchParams.get('section') || searchParams.get('section_id'))) {
      return validationError('filter.section_not cannot be combined with filter.section, section, or section_id')
    }
    const sectionIdParam = parsePositiveIntegerParam(searchParams, 'section_id')
    if (!sectionIdParam.ok) return sectionIdParam.response
    const sectionFilter = parseSectionFilter(searchParams.get('section'))
    let section = sectionFilter.section
    let assignedTo = searchParams.get('assigned_to') || undefined
    const priorityFilter = parsePriorityFilter(searchParams.getAll('priority'))
    if (!priorityFilter) {
      return NextResponse.json(
        { success: false, error: 'Invalid priority. Use urgent, high, medium, low, none or 0-4.' },
        { status: 400 },
      )
    }
    const parsedRestQuery = tasksListOperation.restRequest.safeParse(readQueryParams(tasksListOperation.restRequest, searchParams))
    if (!parsedRestQuery.success) return validationError(parsedRestQuery.error.issues[0].message)
    const restQuery = parsedRestQuery.data
    const { has_due_date: hasDueDate, due_date_before: dueDateBefore, due_date_after: dueDateAfter } = restQuery
    const { created_by: createdBy, created_since: createdSince, has_comments: hasComments, has_attachments: hasAttachments } = restQuery
    const statusParam = parseTaskStatusParam(searchParams.get('status'), tasksListOperation.statuses)
    if (!statusParam) return validationError('status must be open, Normal, Archive, or Deleted')
    let status = statusParam
    let labelsParam = searchParams.getAll('labels')
    let updatedSince = restQuery.updated_since
    let search = restQuery.search
    let limit = Math.min(limitResult.value ?? 50, 100)
    const offset = offsetResult.value
    let sortBy: string = restQuery.sort_by ?? 'updatedAt'
    const sortOrderParam = parseSortOrderParam(searchParams.get('sort_order'), 'desc')
    if (!sortOrderParam) return validationError('sort_order must be asc or desc')
    let sortOrder = sortOrderParam
    let sectionId = sectionIdParam.value ?? sectionFilter.sectionId ?? undefined
    if (listQuery) {
      if (listQuery.query) search = listQuery.query
      if (listQuery.filter.section) {
        const filterSection = parseSectionFilter(listQuery.filter.section)
        sectionId = filterSection.sectionId ?? sectionIdParam.value ?? undefined
        section = filterSection.section
      }
      if (listQuery.filter.assignee !== undefined) {
        const assignee = parseAssigneeFilter(listQuery.filter.assignee)
        if (!assignee.ok) return validationError(assignee.error)
        assignedTo = String(listQuery.filter.assignee)
      }
      if (listQuery.filter.status) {
        const normalizedStatus = normalizeTaskStatus(listQuery.filter.status)
        if (!normalizedStatus) {
          return NextResponse.json(
            {
              success: false,
              error: 'Validation error',
              message: 'filter.status must be open, Normal, Archive, or Deleted',
            },
            { status: 400 },
          )
        }
        status = normalizedStatus
      }
      if (listQuery.filter.label) {
        labelsParam = Array.isArray(listQuery.filter.label)
          ? listQuery.filter.label
          : [listQuery.filter.label]
      }
      if (listQuery.filter.updated_since) updatedSince = listQuery.filter.updated_since
      if (listQuery.sortBy) sortBy = listQuery.sortBy
      if (listQuery.sortOrder) sortOrder = listQuery.sortOrder
      limit = resolveListLimit(listQuery, limit)
    }

    const invalidDateParam = findInvalidDateParam({
      updated_since: updatedSince,
      created_since: createdSince,
      due_date_before: dueDateBefore,
      due_date_after: dueDateAfter,
    })
    if (invalidDateParam) {
      return validationError(`${invalidDateParam} must be a valid date or datetime, e.g. 2026-10-14 or 2026-10-14T03:00:00Z`)
    }

    const filterIdOutOfRange = findIdParamOutOfRange({ section_id: sectionId, section: sectionFilter.sectionId, created_by: createdBy })
    if (filterIdOutOfRange) return validationError(idOutOfRangeMessage(filterIdOutOfRange))

    const TASK_SORT_FIELDS = tasksListOperation.sortFields
    if (listQuery?.sortBy && !TASK_SORT_FIELDS.includes(listQuery.sortBy as (typeof TASK_SORT_FIELDS)[number])) {
      return validationError(`sort must be one of ${TASK_SORT_FIELDS.join(', ')}`)
    }

    const namedBoardId = projectId || boardId
    const includeArchivedBoard = Boolean(namedBoardId)
    const accessibleProjects = await prisma.project.findMany({
      where: {
        ...(namedBoardId ? { id: namedBoardId } : {}),
        status: includeArchivedBoard ? { in: ['Normal', 'Archive'] } : 'Normal',
        ...getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
      },
      select: { id: true }
    })
    const accessibleProjectIds = accessibleProjects.map(p => p.id)

    if (!namedBoardId && accessibleProjectIds.length === 0) {
      return NextResponse.json({
        success: true,
        tasks: [],
        total: 0,
        limit,
        offset,
        nextCursor: null
      })
    }

    const where: any = {
      projectId: { in: accessibleProjectIds },
      ...(status === 'Deleted' ? { ...anyStatusMarker, status } : { status }),
    }

    if (projectId || boardId) {
      const targetId = projectId || boardId
      if (accessibleProjectIds.includes(targetId!)) {
        where.projectId = targetId
      } else {
        console.warn('[MCP] tasks', {
          reason: 'project_not_found_or_access_denied',
          user: { id: user.id, email: user.email },
          query,
          targetProjectId: targetId,
        })
        return NextResponse.json({
          success: false,
          error: 'Project not found or access denied'
        }, { status: 403 })
      }
    }

    if (sectionId !== undefined) {
      where.sectionId = sectionId
    } else if (section) {
      where.section = section
    } else if (sectionNotEnabled) {
      where.section = { notIn: excludedSections, mode: 'insensitive' }
    }

    if (assignedTo) {
      const assignee = parseAssigneeFilter(assignedTo)
      if (!assignee.ok) {
        return validationError(ASSIGNED_TO_FILTER_MESSAGE)
      } else if (assignee.kind === 'ids') {
        if (findIdParamOutOfRange({ assigned_to: assignee.userIds })) return validationError(idOutOfRangeMessage('assigned_to'))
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

    if (priorityFilter.length) {
      const byIndex = { priority: { priority_index: { in: priorityFilter } } }
      where.AND = priorityFilter.includes(0)
        ? [{ OR: [byIndex, { priority: { is: null } }] }]
        : [byIndex]
    }

    const dueDate = buildDueDateFilter(hasDueDate, dueDateBefore, dueDateAfter)
    if (dueDate !== undefined) where.dueDate = dueDate

    const taskLabels = buildLabelFilter(labelsParam)
    if (taskLabels) where.taskLabels = taskLabels

    if (createdBy) {
      where.userId = createdBy
    }

    if (updatedSince) {
      where.updatedAt = { gte: new Date(updatedSince) }
    }
    if (createdSince) {
      where.createdAt = { gte: new Date(createdSince) }
    }

    if (hasComments !== undefined) where.comments = buildPresenceFilter(hasComments)
    if (hasAttachments !== undefined) where.attachments = buildPresenceFilter(hasAttachments)

    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description_: { content: { contains: search, mode: 'insensitive' } } },
        { ticketNumber: { contains: search, mode: 'insensitive' } },
        { numberAliases: { some: { ticketNumber: { equals: search.trim(), mode: 'insensitive' } } } },
      ]
    }

    if (listQuery?.filter.has_pr) {
      const prWhere = hasPrWhere(listQuery.filter.has_pr)
      if (!prWhere) return validationError('filter.has_pr must be red, failing, true, false, open, green, or merged')
      Object.assign(where, prWhere)
    }

    const orderBy = buildTaskOrderBy(sortBy, sortOrder)

    const totalPromise = prisma.task.count({ where })
    void totalPromise.catch(() => undefined)
    const prefetchedDoneTitles = typeof where.projectId === 'number' ? loadDoneTitlesByProject(new Set([where.projectId]), mcpDoneNameFallback) : null
    void prefetchedDoneTitles?.catch(() => undefined)
    const tasks = await prisma.task.findMany({
      where,
      select: {
        id: true,
        blockerCommentId: true,
        waitingOnUserId: true,
        ticketNumber: true,
        uniqueIndex: true,
        title: true,
        section: true,
        description_:true,
        sectionId: true,
        parentTaskId: true,
        projectId: true,
        project: {
          select: {
            id: true,
            title: true,
            staleWarnDays: true,
            staleHotDays: true,
          }
        },
        parentTask: {
          ...((ctx.teamScope != null || (ctx.agentId && agentScopeEnforced())) ? { where: { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } } : {}),
          select: {
            id: true,
            ticketNumber: true,
            title: true,
            uniqueIndex: true,
            projectId: true
          }
        },
        status: true,
        priority: {
          select: {
            Priority_Value: true
          }
        },
        dueDate: true,
        createdAt: true,
        updatedAt: true,
        permanentlyDeleteAt: true,
        sectionChangedAt: true,
        lastCommentAt: true,
        agent: {
          select: mcpVisibleAgentSelect(user.id),
        },
        assignees: {
          where: {
            OR: [
              { agentId: null },
              { agent: accessibleAgentWhere(user.id) },
            ],
          },
          include: {
            user: {
              select: {
                id: true,
                email: true,
                displayName: true,
              },
            },
            agent: { select: mcpVisibleAgentSelect(user.id) },
            agentAssigner: { select: mcpVisibleAgentSelect(user.id) },
          },
        },
        taskLabels: {
          select: {
            label: {
              select: mcpTaskLabelSelect,
            },
          },
        },
        savedContent: {
          where: { userId: ctx.agentId ? -1 : user.id, commentId: null, type: 'Private' },
          select: { id: true, type: true },
        },
        subTasks: {
          where: {
            ...((ctx.teamScope != null || (ctx.agentId && agentScopeEnforced())) ? { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } : {}),
            status: {
              not: "Deleted",
            },
          },
          select:{
            id: true,
            ticketNumber: true,
            title: true,
            uniqueIndex: true,
            projectId: true
          },
          orderBy: {
            createdAt: "asc",
          },
        },
        relatedFromTasks: blockedByRelationsInclude(user.id, ctx.agentId, ctx.teamScope),
      },
      orderBy,
      take: limit,
      ...(cursorId
        ? { cursor: { id: cursorId }, skip: 1 }
        : { skip: usesCursor ? 0 : offset }),
    })
    const uniqueProjects = new Set(tasks.map(t => t.projectId))
    const [total, commentCounts, doneTitlesByProject, tasksWithBlockers, previousTicketNumbers] = await Promise.all([
      totalPromise,
      userCommentCountsByTaskId(tasks.map(task => task.id)),
      tasks.length === 0 ? new Map<number, Set<string>>() : prefetchedDoneTitles ?? loadDoneTitlesByProject(uniqueProjects, mcpDoneNameFallback),
      attachOpenBlockingTasks(
        tasks as Array<(typeof tasks)[number] & TaskWithBlockingRelations>,
      ),
      previousTicketNumbersFor(user.id, tasks),
    ])
    const uniqueSections = new Set(tasks.map(t => t.section).filter(Boolean))

    const taskList: TaskListItem[] = tasksWithBlockers.map(task => {
      recordAgentBoardScopeMiss(task.projectId, "read");
      task = stripForeignTaskRelations(task)
      const agent = mapVisibleMcpAgent(task.agent, user.id, task.projectId)
      const assignees = task.assignees
        .map((assignee) => mapTaskAssignee(assignee, userIdSchema.parse(user.id), task.projectId))
        .filter((assignee): assignee is McpTaskAssignee => Boolean(assignee))
      return {
        id: task.id,
        ticketNumber: task.ticketNumber || undefined,
        blockerCommentId: task.blockerCommentId ?? null,
        ...({ waitingOnUserId: task.waitingOnUserId ?? null }),
        uniqueIndex: task.uniqueIndex,
        title: task.title,
        description: mapTaskDescriptionContent(task),
        section: task.section,
        sectionId: task.sectionId || undefined,
        sectionIsDone: isDoneColumn(task.section, doneTitlesByProject.get(task.projectId), mcpDoneNameFallback),
        boardId: task.projectId,
        boardTitle: task.project.title || '',
        parent_id: (ctx.teamScope != null || (ctx.agentId && agentScopeEnforced())) && !task.parentTask ? undefined : task.parentTaskId || undefined,
        parent_task: task.parentTask
          ? {
              id: task.parentTask.id,
              ticketNumber: task.parentTask.ticketNumber || undefined,
              title: task.parentTask.title,
              uniqueIndex: task.parentTask.uniqueIndex
            }
          : undefined,
        sub_tasks: task.subTasks.map((st) => ({
          id: st.id,
          ticketNumber: st.ticketNumber || undefined,
          title: st.title,
          uniqueIndex: st.uniqueIndex
        })),
        blockingTasks: mapOpenBlockingTasksForRead(task.blockingTasks),
        projectId: task.projectId,
        status: task.status,
        priority: task.priority?.Priority_Value || undefined,
        dueDate: task.dueDate?.toISOString() || undefined,
        assignees,
        assigneeCount: assignees.length,
        labels: task.taskLabels.map(mapMcpTaskLabel),
        labelCount: task.taskLabels.length,
        commentCount: commentCounts.get(task.id) ?? 0,
        savedContent: task.savedContent,
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt?.toISOString() || undefined,
        permanentlyDeleteAt: task.permanentlyDeleteAt?.toISOString() || null,
        ...(agent ? { agent } : {}),
      }
    }).map((task) => withPreviousTicketNumbers(task, previousTicketNumbers))

    const presentedTasks = taskList.map((task) => withTaskPresentation(task))
    const projectedTasks = projectTaskRows(presentedTasks, requestedFields)

    const nextCursor =
      tasks.length === limit
        ? encodeCursor(tasks[tasks.length - 1].id)
        : null

    const response: ListTasksResponse = {
      success: true,
      tasks: projectedTasks,
      total,
      limit,
      offset: usesCursor ? 0 : offset,
      nextCursor,
      ...(listQuery?.fields.length
        ? {}
        : {
            metadata: {
              projectCount: uniqueProjects.size,
              sectionCount: uniqueSections.size,
            },
          }),
    }

    return NextResponse.json(response)
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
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
