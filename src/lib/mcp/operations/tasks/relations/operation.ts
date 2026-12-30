import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import type { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { buildMcpTaskUrl } from '@/lib/mcp/boards/links'
import { normalizeTaskRelationType } from '@/lib/mcp/tasks/relationType'
import {
  isBlockingRelationType,
  sameBlockingEdge,
  wouldCreateBlockingCycle,
} from '@/lib/tasks/blockingRelationCycle'
import {
  findTaskByIdentifier,
  taskIdentifierErrorResponse,
  validateTaskIdentifier,
} from '@/lib/mcp/tasks/resolveTask'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'

const relatedTaskSelect = {
  id: true,
  ticketNumber: true,
  title: true,
  status: true,
  projectId: true,
  uniqueIndex: true,
} satisfies Prisma.TaskSelect

function validationError(message: string) {
  return NextResponse.json(
    { success: false, error: message },
    { status: 400 }
  )
}

function parsePositiveInteger(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : null
}

const idFor = (v: unknown): number | null => parsePositiveInteger(v)
const ticketFor = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request)
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }
  const roleRefusal = await requireAgentWriteRole(ctx)
  if (roleRefusal) return roleRefusal

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { success: false, error: 'Request body must be valid JSON' },
      { status: 400 }
    )
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { success: false, error: 'Request body must be a JSON object' },
      { status: 400 }
    )
  }

  const {
    source_task_id,
    source_ticket_number,
    source_unique_index,
    source_project_id,
    target_task_id,
    target_ticket_number,
    target_unique_index,
    target_project_id,
    project_id,
    relation_type,
  } = body as {
    source_task_id?: unknown
    source_ticket_number?: unknown
    source_unique_index?: unknown
    source_project_id?: unknown
    target_task_id?: unknown
    target_ticket_number?: unknown
    target_unique_index?: unknown
    target_project_id?: unknown
    project_id?: unknown
    relation_type?: unknown
  }

  const projectId = idFor(project_id)
  const sourceIdentifier = {
    task_id: idFor(source_task_id),
    ticket_number: ticketFor(source_ticket_number),
    unique_index: idFor(source_unique_index),
    project_id: idFor(source_project_id) ?? projectId,
  }
  const targetIdentifier = {
    task_id: idFor(target_task_id),
    ticket_number: ticketFor(target_ticket_number),
    unique_index: idFor(target_unique_index),
    project_id: idFor(target_project_id) ?? projectId,
  }

  const sourceValidation = validateTaskIdentifier(sourceIdentifier)
  if (!sourceValidation.valid) {
    return validationError(`Invalid source task identifier: ${sourceValidation.error}`)
  }
  const targetValidation = validateTaskIdentifier(targetIdentifier)
  if (!targetValidation.valid) {
    return validationError(`Invalid target task identifier: ${targetValidation.error}`)
  }

  const relationType = normalizeTaskRelationType(relation_type)
  if (relationType === null) {
    return validationError(
      'relation_type must be one of RelatedTo, BlockedBy, or BlockedTo'
    )
  }

  const [sourceResult, targetResult] = await Promise.allSettled([
    (async () => findTaskByIdentifier(ctx.user, sourceIdentifier, ctx.agentId, undefined, ctx.teamScope))(),
    (async () => findTaskByIdentifier(ctx.user, targetIdentifier, ctx.agentId, undefined, ctx.teamScope))(),
  ])

  let sourceTask
  try {
    if (sourceResult.status === 'rejected') throw sourceResult.reason
    sourceTask = sourceResult.value
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'source_ticket_number')
    if (identifierResponse) return identifierResponse
    throw error
  }

  let targetTask
  try {
    if (targetResult.status === 'rejected') throw targetResult.reason
    targetTask = targetResult.value
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'target_ticket_number')
    if (identifierResponse) return identifierResponse
    throw error
  }

  if (!sourceTask || !targetTask) {
    return NextResponse.json(
      { success: false, error: 'Task not found or access denied' },
      { status: 404 }
    )
  }

  if (sourceTask.id === targetTask.id) {
    return validationError('A task cannot have a relation to itself')
  }

  try {
    const persist = async (db: typeof prisma | Prisma.TransactionClient) => {
      const candidate = {
        sourceTaskId: sourceTask.id,
        targetTaskId: targetTask.id,
        relationType,
      }
      const relationSelect = {
        id: true,
        sourceTaskId: true,
        targetTaskId: true,
        relationType: true,
      } as const
      const [cycleResult, pairRowsResult] = await Promise.allSettled([
        (async () => wouldCreateBlockingCycle(db, candidate))(),
        (async () => isBlockingRelationType(relationType)
          ? db.taskRelations.findMany({
              where: {
                OR: [
                  { sourceTaskId: sourceTask.id, targetTaskId: targetTask.id },
                  { sourceTaskId: targetTask.id, targetTaskId: sourceTask.id },
                ],
              },
              select: relationSelect,
            })
          : [])(),
      ])
      if (cycleResult.status === 'rejected') throw cycleResult.reason
      if (cycleResult.value) return { cycle: true as const }
      if (pairRowsResult.status === 'rejected') throw pairRowsResult.reason
      const pairRows = pairRowsResult.value
      const hasExactRow = pairRows.some(
        (row) => row.sourceTaskId === sourceTask.id && row.targetTaskId === targetTask.id,
      )
      const reverseEquivalent = hasExactRow
        ? undefined
        : pairRows.find(
            (row) =>
              row.sourceTaskId === targetTask.id &&
              row.targetTaskId === sourceTask.id &&
              sameBlockingEdge(row, candidate),
          )
      if (reverseEquivalent) {
        const relation = await db.taskRelations.update({
          where: { id: reverseEquivalent.id },
          data: {
            sourceTaskId: sourceTask.id,
            targetTaskId: targetTask.id,
            relationType,
          },
          select: relationSelect,
        })
        return { relation }
      }
      const relation = await db.taskRelations.upsert({
        where: {
          sourceTaskId_targetTaskId: {
            sourceTaskId: sourceTask.id,
            targetTaskId: targetTask.id,
          },
        },
        create: {
          sourceTaskId: sourceTask.id,
          targetTaskId: targetTask.id,
          relationType,
        },
        update: { relationType },
        select: relationSelect,
      })
      return { relation }
    }
    const result = ctx.teamScope == null ? await persist(prisma) : await prisma.$transaction(async tx => {
      for (const id of [sourceTask.id, targetTask.id].sort((a, b) => a - b)) {
        await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${id} FOR UPDATE`
      }
      const allowed = await tx.task.count({ where: {
        id: { in: [sourceTask.id, targetTask.id] },
        project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
      } })
      return allowed === 2 ? persist(tx) : { notFound: true as const }
    })
    if ('cycle' in result) return validationError('Blocking relation would create a dependency cycle')
    if ('notFound' in result) {
      return NextResponse.json({ success: false, error: 'Task not found or access denied' }, { status: 404 })
    }

    return NextResponse.json({ success: true, relation: result.relation })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Failed to create task relation' },
      { status: 500 }
    )
  }

  })(request)
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request)
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }

  const searchParams = request.nextUrl.searchParams
  const taskId = idFor(Number(searchParams.get('task_id')))
  const ticketNumber = ticketFor(searchParams.get('ticket_number'))
  const uniqueIndex = idFor(Number(searchParams.get('unique_index')))
  const projectId = idFor(Number(searchParams.get('project_id')))
  const identifier = {
    task_id: taskId,
    ticket_number: ticketNumber,
    unique_index: uniqueIndex,
    project_id: projectId,
  }
  const validation = validateTaskIdentifier(identifier)
  if (!validation.valid) {
    return validationError(validation.error)
  }

  let task
  try {
    task = await findTaskByIdentifier(ctx.user, identifier, ctx.agentId, undefined, ctx.teamScope)
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'ticket_number')
    if (identifierResponse) return identifierResponse
    throw error
  }
  if (!task) {
    return NextResponse.json(
      { success: false, error: 'Task not found or access denied' },
      { status: 404 }
    )
  }

  try {
    const accessibleTaskWhere = {
      status: { not: 'Deleted' },
      project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
    } satisfies Prisma.TaskWhereInput
    const relations = await prisma.taskRelations.findMany({
      relationLoadStrategy: 'join',
      where: {
        OR: [
          {
            sourceTaskId: task.id,
            targetTask: accessibleTaskWhere,
          },
          {
            targetTaskId: task.id,
            sourceTask: accessibleTaskWhere,
          },
        ],
      },
      select: {
        sourceTaskId: true,
        relationType: true,
        sourceTask: { select: relatedTaskSelect },
        targetTask: { select: relatedTaskSelect },
      },
      orderBy: { createdAt: 'asc' },
    })

    return NextResponse.json({
      success: true,
      relations: relations.map((relation) => {
        const outgoing = relation.sourceTaskId === task.id
        const otherTask = outgoing ? relation.targetTask : relation.sourceTask

        return {
          relationType: relation.relationType,
          direction: outgoing ? 'outgoing' : 'incoming',
          otherTask: {
            ...otherTask,
            url: buildMcpTaskUrl(otherTask.projectId, otherTask.uniqueIndex),
          },
        }
      }),
    })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Failed to list task relations' },
      { status: 500 }
    )
  }

  })(request)
}

export async function DELETE(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request)
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }
  const roleRefusal = await requireAgentWriteRole(ctx)
  if (roleRefusal) return roleRefusal

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { success: false, error: 'Request body must be valid JSON' },
      { status: 400 }
    )
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { success: false, error: 'Request body must be a JSON object' },
      { status: 400 }
    )
  }

  const {
    source_task_id,
    source_ticket_number,
    source_unique_index,
    source_project_id,
    target_task_id,
    target_ticket_number,
    target_unique_index,
    target_project_id,
    project_id,
  } = body as Record<string, unknown>

  const projectId = idFor(project_id)
  const sourceIdentifier = {
    task_id: idFor(source_task_id),
    ticket_number: ticketFor(source_ticket_number),
    unique_index: idFor(source_unique_index),
    project_id: idFor(source_project_id) ?? projectId,
  }
  const targetIdentifier = {
    task_id: idFor(target_task_id),
    ticket_number: ticketFor(target_ticket_number),
    unique_index: idFor(target_unique_index),
    project_id: idFor(target_project_id) ?? projectId,
  }

  const sourceValidation = validateTaskIdentifier(sourceIdentifier)
  if (!sourceValidation.valid) {
    return validationError(`Invalid source task identifier: ${sourceValidation.error}`)
  }
  const targetValidation = validateTaskIdentifier(targetIdentifier)
  if (!targetValidation.valid) {
    return validationError(`Invalid target task identifier: ${targetValidation.error}`)
  }

  const [sourceResult, targetResult] = await Promise.allSettled([
    (async () => findTaskByIdentifier(ctx.user, sourceIdentifier, ctx.agentId, undefined, ctx.teamScope))(),
    (async () => findTaskByIdentifier(ctx.user, targetIdentifier, ctx.agentId, undefined, ctx.teamScope))(),
  ])

  let sourceTask
  try {
    if (sourceResult.status === 'rejected') throw sourceResult.reason
    sourceTask = sourceResult.value
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'source_ticket_number')
    if (identifierResponse) return identifierResponse
    throw error
  }

  let targetTask
  try {
    if (targetResult.status === 'rejected') throw targetResult.reason
    targetTask = targetResult.value
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error, 'target_ticket_number')
    if (identifierResponse) return identifierResponse
    throw error
  }
  if (!sourceTask || !targetTask) {
    return NextResponse.json(
      { success: false, error: 'Task not found or access denied' },
      { status: 404 }
    )
  }

  try {
    const result = await prisma.taskRelations.deleteMany({
      where: { sourceTaskId: sourceTask.id, targetTaskId: targetTask.id,
        ...(ctx.teamScope == null ? {} : {
          sourceTask: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
          targetTask: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
        }),
      },
    })
    return NextResponse.json({ success: true, deleted: result.count })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Failed to delete task relation' },
      { status: 500 }
    )
  }

  })(request)
}
