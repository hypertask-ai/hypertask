import type { AgentId, ProjectId, TaskId, UserId } from '@/lib/ids'
import { forwardedRefusal, RefusalError, refusalOf, ServerError } from '@/lib/api/refusal'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { agentIdSchema, userIdSchema } from "@/lib/identity";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { NextRequest, NextResponse } from 'next/server'
import type { McpAuthContext } from '@/lib/mcp/auth'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { parseInt32Id } from '@/lib/mcp/parseInt32Id'
import { readTaskWriteBody, refuseUnknownFields } from '@/lib/mcp/registry/task-write-body'
import { tasksUpdateAcceptedFields, tasksUpdateFieldAliases } from '@/lib/mcp/registry/tasks-update'
import {
  mapTaskToMcpGetResponse,
  taskMcpGetInclude,
} from '@/lib/mcp/tasks/mappers'
import {
  executeTaskUpdate,
  type TaskClearAssigneesHandler,
  type TaskUpdateAssigneeHandler,
  type UpdateTaskBody,
} from '@/lib/mcp/tasks/updateTask'
import type { TaskDetail } from '@/lib/mcp/tasks/types'
import { findReusedKeyCollisions, findTaskByIdentifier, type ReusedTicketKeyCollision } from '@/lib/mcp/tasks/resolveTask'
import prisma from '@/lib/prisma'
import { nameMovedTicketKeys } from '@/lib/mcp/tasks/previousTicketNumbers'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import type { IUser } from '@/models/model'
import getMemberAndOwner from '@/utils/controllers/getMemberAndOwnerForBoard'
import { requireRole } from '@/lib/mcp/agents/scopes'

const MAX_BATCH_ITEMS = 100
const BATCH_FIELDS = ['op', 'task_ids', 'ticket_numbers', 'identifiers', 'project_id', 'updates']
const IDENTIFIER_FIELDS = ['task_id', 'ticket_number', 'unique_index', 'project_id']
const BATCH_UPDATE_FIELDS = tasksUpdateAcceptedFields.filter((field) => field !== 'dry_run')

type BatchGetIdentifier = { task_id?: number; ticket_number?: string; unique_index?: number; project_id?: number }

type BatchDependencies = {
  assignAssignees: TaskUpdateAssigneeHandler
  clearAssignees?: TaskClearAssigneesHandler
}

type BatchUpdateSuccess = {
  task_id: number
  success: true
  task: TaskDetail
}

type BatchUpdateError = {
  task_id: number
  success: false
  error: string
  code?: string
  field?: string
  [key: string]: unknown
}

type BatchUpdateResult = BatchUpdateSuccess | BatchUpdateError

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function fieldErrorResponse(
  field: string,
  message: string,
  status = 400
) {
  return NextResponse.json(
    buildFieldError('invalid_field', field, message),
    { status }
  )
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && parseInt32Id(value) !== null
}

async function assignBatchTaskUsers(input: {
  taskId: TaskId
  projectId: ProjectId
  userIds: number[]
  intent: 'assign' | 'unassign'
  user: {
    id: number
    email: string
    displayName: string | null
    photoURL: string | null
  }
  agentId: AgentId | null
}) {
  const allowedMemberIds =
    input.intent === 'unassign' ? [] : await getMemberAndOwner(input.projectId)
  if (typeof allowedMemberIds === 'string') {
    throw new ServerError('Could not resolve project members')
  }

  const allowedSet = new Set<number>(allowedMemberIds)
  const invalidUserIds =
    input.intent === 'unassign'
      ? []
      : input.userIds.filter((userId) => !allowedSet.has(userId))
  if (invalidUserIds.length > 0) {
    throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'assignee',
      message: `User(s) ${invalidUserIds.join(', ')} are not members of this project. Only project owner and members can be assigned.` })
  }

  const currentUser: IUser = {
    id: input.user.id,
    email: input.user.email,
    displayName: input.user.displayName ?? undefined,
    photoURL: input.user.photoURL ?? undefined,
    uid: '',
    stripe_customer_id: '',
    joinedAt: new Date(),
    UserSettingId: '',
    UserSetting: {} as IUser['UserSetting'],
  }

  const { default: assigneesAssign } = await import(
    '@/utils/controllers/assignees/assign'
  )
  for (const userId of input.userIds) {
    const response = await assigneesAssign(
      currentUser,
      userIdSchema.parse(userId),
      input.taskId,
      undefined,
      input.agentId == null ? undefined : agentIdSchema.parse(input.agentId),
      { intent: input.intent }
    )
    if (response.status !== 200) {
      const message = (response.json as { message?: string }).message ?? 'Failed to assign users'
      throw forwardedRefusal(response.status, (response.json as { code?: string }).code ?? 'invalid_field', message, 'assignee') ?? new ServerError(message)
    }
  }
}

async function handleBatchGet(
  ctx: McpAuthContext,
  taskIds: number[]
): Promise<NextResponse> {
  if (taskIds.length > MAX_BATCH_ITEMS) {
    return fieldErrorResponse(
      'task_ids',
      `task_ids cannot contain more than ${MAX_BATCH_ITEMS} items`
    )
  }

  if (!taskIds.every(isPositiveInteger)) {
    return fieldErrorResponse(
      'task_ids',
      'task_ids must be an array of positive integers'
    )
  }

  const tasks = await prisma.task.findMany({
    where: {
      id: { in: taskIds },
      project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
    },
    omit: { descriptionJson: true },
    include: taskMcpGetInclude(ctx.user.id, ctx.agentId, ctx.teamScope),
    relationLoadStrategy: 'join',
  })

  const named = await nameMovedTicketKeys(
    ctx.user.id as UserId,
    tasks.map((task) => mapTaskToMcpGetResponse(task, ctx.user.id, ctx.agentId, ctx.teamScope)),
  )
  const tasksById = new Map(named.map((task) => [task.id, task]))

  return NextResponse.json({
    success: true,
    tasks: taskIds.flatMap((taskId) => {
      const task = tasksById.get(taskId)
      return task ? [task] : []
    }),
    notFound: taskIds.filter((taskId) => !tasksById.has(taskId)),
  })
}

function perItemFieldError(
  taskId: TaskId,
  code: 'invalid_field' | 'missing_field' | 'not_found' | 'forbidden',
  field: string,
  error: string
): BatchUpdateResult {
  const fieldError = buildFieldError(code, field, error)
  return {
    task_id: taskId,
    success: false,
    error: fieldError.error,
    code: fieldError.code,
    field: fieldError.field,
  }
}

async function handleBatchUpdateItem(
  request: NextRequest,
  ctx: McpAuthContext,
  rawUpdate: unknown,
  dependencies: BatchDependencies
): Promise<BatchUpdateResult> {
  const taskId =
    isRecord(rawUpdate) && isPositiveInteger(rawUpdate.task_id)
      ? rawUpdate.task_id as TaskId
      : 0 as TaskId

  if (!isRecord(rawUpdate)) {
    return perItemFieldError(
      taskId,
      'invalid_field',
      'updates',
      'Each update must be a JSON object'
    )
  }

  if (!isPositiveInteger(rawUpdate.task_id)) {
    return perItemFieldError(
      taskId,
      rawUpdate.task_id === undefined ? 'missing_field' : 'invalid_field',
      'task_id',
      'task_id must be a positive integer'
    )
  }

  if (rawUpdate.dry_run !== undefined) {
    return perItemFieldError(
      taskId,
      'invalid_field',
      'dry_run',
      'dry_run is not supported for batch updates'
    )
  }

  const read = readTaskWriteBody(rawUpdate, BATCH_UPDATE_FIELDS, tasksUpdateFieldAliases)
  if (!read.ok) return perItemFieldError(taskId, 'invalid_field', read.refused.field, read.refused.error)

  try {
    const execution = await executeTaskUpdate({
      request,
      ctx,
      requestBody: read.body as UpdateTaskBody,
      assignAssignees: dependencies.assignAssignees,
      clearAssignees: dependencies.clearAssignees,
      strictSideEffectFailures: true,
    })
    const body = (await execution.response.json()) as Record<string, unknown>

    if (execution.outcome === 'not_found') {
      return perItemFieldError(
        taskId,
        'not_found',
        'task_id',
        'Task not found or access denied'
      )
    }

    if (
      execution.response.ok &&
      body.success === true &&
      isRecord(body.task)
    ) {
      return {
        task_id: taskId,
        success: true,
        task: body.task as unknown as TaskDetail,
      }
    }

    return {
      ...body,
      ...(execution.response.status === 402 ? { status: 402 } : {}),
      task_id: taskId,
      success: false,
      error:
        typeof body.error === 'string'
          ? body.error
          : 'Task update failed',
    } as BatchUpdateError
  } catch (error) {
    if (isPlanLimitReachedError(error)) {
      const refusal = planLimitResponse(error);
      return { ...refusal.body, task_id: taskId, status: refusal.status };
    }
    const refusal = refusalOf(error)
    if (refusal) return { task_id: taskId, success: false, error: refusal.message, status: refusal.status, code: refusal.reason }
    reportMcpOperationCrash(request, error)
    return {
      task_id: taskId,
      success: false,
      error: 'Internal server error',
    }
  }
}

async function handleBatchUpdate(
  request: NextRequest,
  ctx: McpAuthContext,
  updates: unknown[],
  dependencies: BatchDependencies
): Promise<NextResponse> {
  if (ctx.agentId) {
    const scopeError = await requireRole(ctx, 'write')
    if (scopeError) return scopeError
  }

  if (updates.length > MAX_BATCH_ITEMS) {
    return fieldErrorResponse(
      'updates',
      `updates cannot contain more than ${MAX_BATCH_ITEMS} items`
    )
  }

  const results = new Array<BatchUpdateResult>(updates.length)
  const taskUpdateTails = new Map<number, Promise<void>>()
  let nextIndex = 0
  const workers = Array.from({ length: 5 }, async () => {
    while (nextIndex < updates.length) {
      const index = nextIndex++
      const update = updates[index]

      const taskId =
        isRecord(update) && isPositiveInteger(update.task_id)
          ? update.task_id
          : null
      const previousUpdate =
        taskId === null
          ? Promise.resolve()
          : taskUpdateTails.get(taskId) ?? Promise.resolve()
      const currentUpdate = previousUpdate.then(async () => {
        results[index] = await handleBatchUpdateItem(
          request,
          ctx,
          update,
          dependencies
        )
      })
      if (taskId !== null) {
        taskUpdateTails.set(
          taskId,
          currentUpdate.then(
            () => undefined,
            () => undefined
          )
        )
      }
      await currentUpdate
    }
  })
  await Promise.all(workers)

  const refusal = results.find(isPlanLimitReachedError)
  if (isPlanLimitReachedError(refusal)) {
    const response = planLimitResponse(refusal)
    return NextResponse.json({ ...response.body, results }, { status: response.status })
  }
  return NextResponse.json({ success: true, results })
}

async function handleBatchGetByIdentifiers(ctx: McpAuthContext, items: BatchGetIdentifier[], field: 'ticket_numbers' | 'identifiers'): Promise<NextResponse> {
  if (items.length > MAX_BATCH_ITEMS) return fieldErrorResponse(field, `${field} cannot contain more than ${MAX_BATCH_ITEMS} items`)
  const resolved = await Promise.all(items.map(async (item) => ({ item, id: (await findTaskByIdentifier(ctx.user, item, ctx.agentId, undefined, ctx.teamScope).catch((error: unknown) => {
    console.warn("[batchTasks] Could not resolve a ticket identifier", error instanceof Error ? error.message : String(error))
    return null
  }))?.id ?? null })))
  const ids = [...new Set(resolved.flatMap((e) => (e.id ? [e.id] : [])))]
  const rows = ids.length ? await prisma.task.findMany({ where: { id: { in: ids }, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) }, include: taskMcpGetInclude(ctx.user.id, ctx.agentId, ctx.teamScope) }) : []
  const byId = new Map(rows.map((t) => [t.id, mapTaskToMcpGetResponse(t, ctx.user.id, ctx.agentId, ctx.teamScope)]))
  const collisions: ReusedTicketKeyCollision[] = typeof findReusedKeyCollisions === 'function' && rows.length
    ? (await Promise.all(resolved.map((e) => { const row = e.id ? rows.find((t) => t.id === e.id) : undefined; return row && (e.item.ticket_number || e.item.unique_index != null) ? findReusedKeyCollisions(ctx.user, [row], { ticketNumbers: e.item.ticket_number ? [e.item.ticket_number] : undefined, uniqueIndex: e.item.unique_index ?? null, projectId: e.item.project_id ?? null }, ctx.agentId, undefined, ctx.teamScope) : [] }))).flat()
    : []
  const seen = new Set<number>()
  const tasks = resolved.flatMap((e) => { const m = e.id ? byId.get(e.id) : undefined; if (!m || seen.has(m.id)) return []; seen.add(m.id); return [m] })
  const notFound = resolved.flatMap((e) => (e.id && byId.has(e.id) ? [] : [field === 'ticket_numbers' && e.item.ticket_number ? e.item.ticket_number : e.item]))
  return NextResponse.json({ success: true, tasks, notFound, ...(collisions.length ? { reusedKeyCollisions: collisions } : {}) })
}

export async function handleBatchBody(
  request: NextRequest,
  ctx: McpAuthContext,
  body: unknown,
  dependencies: BatchDependencies = {
    assignAssignees: assignBatchTaskUsers,
  }
): Promise<NextResponse> {
  if (!isRecord(body)) {
    return fieldErrorResponse('body', 'Request body must be a JSON object')
  }
  const unknownField = refuseUnknownFields(body, BATCH_FIELDS)
  if (unknownField) return unknownField

  if (body.op === 'get') {
    if (Array.isArray(body.ticket_numbers)) {
      const projectId = isPositiveInteger(body.project_id) ? body.project_id : undefined
      if (!body.ticket_numbers.every((v): v is string => typeof v === 'string' && v.trim().length > 0)) return fieldErrorResponse('ticket_numbers', 'ticket_numbers must be an array of non-empty strings')
      return handleBatchGetByIdentifiers(ctx, body.ticket_numbers.map((ticket_number) => ({ ticket_number: ticket_number.trim(), ...(projectId ? { project_id: projectId } : {}) })), 'ticket_numbers')
    }
    if (Array.isArray(body.identifiers)) {
      if (!body.identifiers.every(isRecord)) return fieldErrorResponse('identifiers', 'identifiers must be an array of identifier objects')
      const unknownIdentifier = body.identifiers.map((item) => refuseUnknownFields(item, IDENTIFIER_FIELDS)).find(Boolean)
      if (unknownIdentifier) return unknownIdentifier
      return handleBatchGetByIdentifiers(ctx, body.identifiers as BatchGetIdentifier[], 'identifiers')
    }
    if (!Array.isArray(body.task_ids)) {
      return fieldErrorResponse(
        'task_ids',
        'task_ids must be an array of positive integers'
      )
    }
    return handleBatchGet(ctx, body.task_ids)
  }

  if (body.op === 'update') {
    if (!Array.isArray(body.updates)) {
      return fieldErrorResponse('updates', 'updates must be an array')
    }
    return handleBatchUpdate(request, ctx, body.updates, dependencies)
  }

  return fieldErrorResponse('op', 'op must be either "get" or "update"')
}
