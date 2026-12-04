import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { findTaskByIdentifier, taskIdentifierErrorResponse, TaskIdentifierOutOfRangeError } from '@/lib/mcp/tasks/resolveTask'
import { createCommentService } from '@/utils/controllers/comments/createCommentService'
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml'
import { buildEscalationCommentHtml } from '@/lib/mcp/tasks/escalationHtml'
import type { WebhookDelivery } from '@/lib/mcp/webhooks/events'
import { findIdParamOutOfRange } from '@/lib/mcp/listParams'
import { z } from 'zod'

function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
}
const requestBodySchema = z.record(z.string(), z.unknown())
const idFor = (v: unknown): number | null => z.number().int().positive().safeParse(v).data ?? null
const ticketFor = (v: unknown): string | null =>
  z.string().trim().min(1).safeParse(v).data ?? null

const MAX_REASON = 2000
const MAX_SUMMARY = 5000
const reasonSchema = z.string().trim().min(1).max(MAX_REASON)
const attemptsSummarySchema = z.string().trim().max(MAX_SUMMARY)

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

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 })
    }
    const parsedBody = requestBodySchema.safeParse(rawBody)
    if (!parsedBody.success) return validationError('Request body must be a JSON object')
    const body = parsedBody.data

    const taskId = idFor(body.task_id)
    const ticketNumber = ticketFor(body.ticket_number)
    const projectId = idFor(body.project_id)
    if (taskId === null && ticketNumber === null) {
      return validationError('Provide task_id or ticket_number', 'task_id')
    }

    const parsedReason = reasonSchema.safeParse(body.reason)
    if (!parsedReason.success) {
      const tooLong = parsedReason.error.issues.some((issue) => issue.code === 'too_big')
      return validationError(tooLong ? `reason may be at most ${MAX_REASON} characters` : 'reason is required', 'reason')
    }
    const reason = parsedReason.data

    let attemptsSummary: string | undefined
    if (body.attempts_summary !== undefined && body.attempts_summary !== null) {
      const parsedSummary = attemptsSummarySchema.safeParse(body.attempts_summary)
      if (!parsedSummary.success) {
        const tooLong = parsedSummary.error.issues.some((issue) => issue.code === 'too_big')
        const message = tooLong ? `attempts_summary may be at most ${MAX_SUMMARY} characters` : 'attempts_summary must be a string'
        return validationError(message, 'attempts_summary')
      }
      const s = parsedSummary.data
      attemptsSummary = s === '' ? undefined : s
    }

    const outOfRange = findIdParamOutOfRange({ task_id: taskId, project_id: projectId })
    if (outOfRange) throw new TaskIdentifierOutOfRangeError(outOfRange)

    const task = await findTaskByIdentifier(
      ctx.user,
      { task_id: taskId, ticket_number: ticketNumber, project_id: projectId },
      ctx.agentId, undefined, ctx.teamScope
    )
    if (!task) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const [taskOwner, currentUser] = await Promise.all([
      prisma.task.findUnique({
        where: { id: task.id, ...(ctx.teamScope != null ? { project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } : {}) },
        select: { userId: true, title: true, ticketNumber: true },
      }),
      prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { id: true, email: true, displayName: true, photoURL: true },
      }),
    ])
    if (!taskOwner || !currentUser) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const html = sanitizeRichHtml(buildEscalationCommentHtml({ reason, attemptsSummary }))

    const escalatedEvent: WebhookDelivery = {
      event: 'task.escalated',
      data: {
        task: {
          id: task.id,
          ticketNumber: taskOwner.ticketNumber ?? null,
          projectId: task.projectId,
          title: taskOwner.title,
        },
        reason,
        actor: { userId: ctx.user.id, agentId: ctx.agentId ?? null },
      },
    }

    const comment = await createCommentService({
      text: html,
      kind: 'question',
      creatorId: ctx.user.id,
      taskId: task.id,
      ownerId: taskOwner.userId,
      currentUser,
      agentId: ctx.agentId ?? undefined,
      teamScope: ctx.teamScope,
      extraBoardWebhookEvents: [escalatedEvent],
    })

    return NextResponse.json(
      { success: true, escalated: true, taskId: task.id, commentId: comment.id },
      { status: 201 }
    )
  } catch (error) {
    if (error instanceof AgentWritingError) return NextResponse.json({ success: false, error: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 })
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    console.error('[MCP Task Escalate] Error:', error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
