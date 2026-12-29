import type { AgentId, ProjectId, UserId } from '@/lib/ids'
import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import prisma from '@/lib/prisma'
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { createCommentService } from '@/utils/controllers/comments/createCommentService'
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml'
import { buildEscalationCommentHtml } from '@/lib/mcp/tasks/escalationHtml'
import type { WebhookDelivery } from '@/lib/mcp/webhooks/events'

function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
}
const optionalId = z.number().int().positive().optional().catch(undefined)
const escalateBodySchema = z.object({
  task_id: optionalId,
  ticket_number: z.string().trim().min(1).optional().catch(undefined),
  project_id: optionalId,
  reason: z.unknown().optional(),
  attempts_summary: z.unknown().optional(),
})

const MAX_REASON = 2000
const MAX_SUMMARY = 5000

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
    const parsed = escalateBodySchema.safeParse(rawBody)
    if (!parsed.success) return validationError('Request body must be a JSON object')
    const body = parsed.data

    const taskId = body.task_id ?? null
    const ticketNumber = body.ticket_number ?? null
    const projectId = body.project_id ?? null
    if (taskId === null && ticketNumber === null) {
      return validationError('Provide task_id or ticket_number', 'task_id')
    }

    if (typeof body.reason !== 'string' || body.reason.trim() === '') {
      return validationError('reason is required', 'reason')
    }
    const reason = body.reason.trim()
    if (reason.length > MAX_REASON) {
      return validationError(`reason may be at most ${MAX_REASON} characters`, 'reason')
    }

    let attemptsSummary: string | undefined
    if (body.attempts_summary !== undefined && body.attempts_summary !== null) {
      if (typeof body.attempts_summary !== 'string') {
        return validationError('attempts_summary must be a string', 'attempts_summary')
      }
      const s = body.attempts_summary.trim()
      if (s.length > MAX_SUMMARY) {
        return validationError(`attempts_summary may be at most ${MAX_SUMMARY} characters`, 'attempts_summary')
      }
      attemptsSummary = s === '' ? undefined : s
    }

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
          projectId: task.projectId as ProjectId,
          title: taskOwner.title,
        },
        reason,
        actor: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null ?? null },
      },
    }

    return await withIdempotentResponse(
      { request, operation: 'escalate_task', ctx, projectId: task.projectId, requestBody: body },
      async () => {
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
      },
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
