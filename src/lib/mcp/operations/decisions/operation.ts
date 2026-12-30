import type { AgentId, TaskId, UserId } from "@/lib/ids"
import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { enforceAgentWriting } from '@/lib/agents/writingEnforcement'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { lockTaskTeamScope, TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes"
import { RefusalError } from '@/lib/api/refusal'
import { defineReadOperation } from '@/lib/mcp/defineOperation'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import type { DecisionRequest } from '@prisma/client'
import { DecisionRequestStatus } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import type { ZodError } from 'zod'

import { findTaskByIdentifier, validateTaskIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { decisionsCreateOperation, decisionsListOperation } from '@/lib/mcp/registry/decisions'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import prisma from '@/lib/prisma'
import { createCommentService } from '@/utils/controllers/comments/createCommentService'
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml'

function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
}

function firstIssueError({ issues: [issue] }: Pick<ZodError, 'issues'>) {
  return validationError(issue.message, String(issue.path[0]))
}

function mapDecisionRequest(row: DecisionRequest) {
  return {
    id: row.id,
    taskId: row.taskId,
    question: row.question,
    options: row.options,
    status: row.status.toLowerCase(),
    answer: row.answer,
    answerNote: row.answerNote,
    createdAt: row.createdAt,
    answeredAt: row.answeredAt,
    commentId: row.commentId,
  }
}

function decisionCommentHtml(question: string, options: string[]) {
  const optionItems = options.map((option) => `<li>${option}</li>`).join('')
  return sanitizeRichHtml(
    `<p><strong>Decision needed:</strong> ${question}</p>` +
      `<ol>${optionItems}</ol>` +
      '<p>Reply with your choice.</p>'
  )
}

function statusFilterFor(status: 'pending' | 'answered' | 'cancelled') {
  return {
    pending: DecisionRequestStatus.Pending,
    answered: DecisionRequestStatus.Answered,
    cancelled: DecisionRequestStatus.Cancelled,
  }[status]
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    let body: Record<string, unknown>
    try {
      const parsed = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return validationError('Request body must be a JSON object')
      }
      body = parsed as Record<string, unknown>
    } catch {
      return NextResponse.json(
        { success: false, error: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const identifier = decisionsCreateOperation.restTask.parse(body)
    const identifierValidation = validateTaskIdentifier(identifier)
    if (!identifierValidation.valid) {
      return validationError(identifierValidation.error, identifierValidation.field)
    }

    const parsedDecision = decisionsCreateOperation.restRequest.safeParse(body)
    if (!parsedDecision.success) return firstIssueError(parsedDecision.error)
    const { question, options } = parsedDecision.data

    const [taskResult, currentUserResult, writingResult] = await Promise.allSettled([
      (async () => findTaskByIdentifier(ctx.user, identifier, ctx.agentId, undefined, ctx.teamScope))(),
      (async () => prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { id: true, email: true, displayName: true, photoURL: true },
      }))(),
      (async () => {
        const text = decisionCommentHtml(question, options)
        await enforceAgentWriting(ctx.user.id, ctx.agentId, { text })
        return text
      })(),
    ])
    if (taskResult.status === 'rejected') throw taskResult.reason
    const task = taskResult.value
    if (!task) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const [taskOwner] = await Promise.all([
      prisma.task.findUnique({ where: { id: task.id, ...(ctx.teamScope != null ? { project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } : {}) }, select: { userId: true } }),
    ])
    if (currentUserResult.status === 'rejected') throw currentUserResult.reason
    const currentUser = currentUserResult.value
    if (!taskOwner || !currentUser) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    if (writingResult.status === 'rejected') throw writingResult.reason
    const commentText = writingResult.value

    return await withIdempotentResponse(
      { request, operation: 'create_decision', ctx, projectId: task.projectId, requestBody: body },
      async (keepClaim) => {
    const decisionRequestWrite = (tx: import('@prisma/client').Prisma.TransactionClient) => tx.decisionRequest.create({
      data: {
        taskId: task.id,
        question,
        options,
        status: DecisionRequestStatus.Pending,
        createdById: ctx.user.id,
        agentId: ctx.agentId ?? null,
      },
    })
    const decisionRequest = ctx.teamScope != null ? await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, task.id as TaskId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope)
      return decisionRequestWrite(tx)
    }) : await decisionRequestWrite(prisma)
    keepClaim()

    const comment = await createCommentService({
      text: commentText,
      kind: 'question',
      creatorId: ctx.user.id,
      taskId: task.id,
      ownerId: taskOwner.userId,
      currentUser,
      agentId: ctx.agentId ?? undefined,
      teamScope: ctx.teamScope,
    })

    const savedDecisionRequestWrite = (tx: import('@prisma/client').Prisma.TransactionClient) => tx.decisionRequest.update({
      where: { id: decisionRequest.id },
      data: { commentId: comment.id },
    })
    const savedDecisionRequest = ctx.teamScope != null ? await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, task.id as TaskId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope)
      return savedDecisionRequestWrite(tx)
    }) : await savedDecisionRequestWrite(prisma)

    return NextResponse.json(
      {
        success: true,
        decision_request: mapDecisionRequest(savedDecisionRequest),
        comment_id: comment.id,
      },
      { status: 201 }
    )
      },
    )
  } catch (error) {
    if (error instanceof AgentWritingError) return NextResponse.json({ success: false, error: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 })
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(defineReadOperation({
    query: { schema: decisionsListOperation.restTask, refuse: firstIssueError },
    async read({ request, ctx, query: identifier }) {
      const identifierValidation = validateTaskIdentifier(identifier)
      if (!identifierValidation.valid) {
        return validationError(identifierValidation.error, identifierValidation.field)
      }

      const { restRequest } = decisionsListOperation
      const filters = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams))
      if (!filters.success) return firstIssueError(filters.error)
      const { status } = filters.data

      const task = await findTaskByIdentifier(
        ctx.user,
        identifier,
        ctx.agentId, undefined, ctx.teamScope
      )
      if (!task) {
        throw new RefusalError({ status: 404, reason: 'not_found', message: 'Task not found or access denied' })
      }

      const decisionRequests = await prisma.decisionRequest.findMany({
        where: {
          taskId: task.id,
          ...(status ? { status: statusFilterFor(status) } : {}),
        },
        orderBy: { createdAt: 'desc' },
      })

      return { success: true, decision_requests: decisionRequests.map(mapDecisionRequest) }
    },
    mapError: (error) => error instanceof TaskTeamScopeError
      ? NextResponse.json({ success: false, error: error.message }, { status: 404 })
      : taskIdentifierErrorResponse(error),
  }))(request)
}
