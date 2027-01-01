import type { AgentId, TaskId, UserId } from "@/lib/ids"
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { lockTaskTeamScope, TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body'
import prisma from '@/lib/prisma'
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { normalizeSessionStatus, sessionStatuses } from '@/lib/mcp/tasks/sessionStatus'

function unauthorized() {
  return NextResponse.json(
    { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
    { status: 401 }
  )
}
function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
}
const idFor = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null
const ticketFor = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null

const sessionBodySchema = z.looseObject({
  task_id: z.unknown().optional(),
  ticket_number: z.unknown().optional(),
  project_id: z.unknown().optional(),
  session_id: z.unknown().optional(),
  status: z.unknown().optional(),
  resume_command: z.unknown().optional(),
})

const SESSION_SELECT = {
  sessionId: true,
  taskId: true,
  resumeCommand: true,
  status: true,
  agentId: true,
  startedById: true,
  createdAt: true,
  lastSeenAt: true,
} as const

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) return unauthorized()
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    let body: z.infer<typeof sessionBodySchema>
    try {
      const parsedBody = sessionBodySchema.safeParse(await request.json())
      if (!parsedBody.success) return validationError('Request body must be a JSON object')
      body = parsedBody.data
    } catch {
      return NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 })
    }

    const unknownField = refuseUnknownFields(body, Object.keys(sessionBodySchema.shape))
    if (unknownField) return unknownField

    const taskId = idFor(body.task_id)
    const ticketNumber = ticketFor(body.ticket_number)
    const projectId = idFor(body.project_id)
    if (taskId === null && ticketNumber === null) {
      return validationError('Provide task_id or ticket_number', 'task_id')
    }

    const sessionId = ticketFor(body.session_id)
    if (sessionId === null) {
      return validationError('session_id is required', 'session_id')
    }
    if (sessionId.length > 200) {
      return validationError('session_id may be at most 200 characters', 'session_id')
    }

    const status = normalizeSessionStatus(body.status)
    if (status === null) {
      return validationError(`status must be one of ${sessionStatuses.join(', ')}`, 'status')
    }

    let resumeCommand: string | undefined
    if (body.resume_command !== undefined && body.resume_command !== null) {
      if (typeof body.resume_command !== 'string') {
        return validationError('resume_command must be a string', 'resume_command')
      }
      const rc = body.resume_command.trim()
      if (rc.length > 1000) {
        return validationError('resume_command may be at most 1000 characters', 'resume_command')
      }
      resumeCommand = rc === '' ? undefined : rc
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

    const reconcile = async (db: import("@prisma/client").Prisma.TransactionClient) => {
      const existing = await db.taskSession.findUnique({
        where: { sessionId },
        select: { startedById: true, agentId: true, taskId: true },
      })
      if (existing) {
        if (existing.taskId !== task.id) {
          return NextResponse.json(
            { success: false, error: 'Session not found or access denied' },
            { status: 404 }
          )
        }
        const ownedByCaller = ctx.agentId !== null
          ? existing.agentId === ctx.agentId
          : existing.startedById === ctx.user.id
        if (!ownedByCaller) {
          return NextResponse.json(
            { success: false, error: 'This session belongs to a different owner' },
            { status: 403 }
          )
        }
        const session = await db.taskSession.update({
          where: { sessionId },
          data: {
            status,
            lastSeenAt: new Date(),
            ...(resumeCommand !== undefined ? { resumeCommand } : {}),
          },
          select: SESSION_SELECT,
        })
        return NextResponse.json({ success: true, session })
      }

      try {
        const session = await db.taskSession.create({
          data: {
            sessionId,
            taskId: task.id,
            resumeCommand,
            status,
            agentId: ctx.agentId ?? null,
            startedById: ctx.user.id,
          },
          select: SESSION_SELECT,
        })
        return NextResponse.json({ success: true, session })
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          (err as { code?: string }).code === 'P2002'
        ) {
          const owned = await db.taskSession.findUnique({
            where: { sessionId },
            select: { startedById: true, agentId: true, taskId: true },
          })
          if (!owned || owned.taskId !== task.id) {
            return NextResponse.json(
              { success: false, error: 'Session not found or access denied' },
              { status: 404 }
            )
          }
          const ownedByCaller = ctx.agentId !== null
            ? owned.agentId === ctx.agentId
            : owned.startedById === ctx.user.id
          if (!ownedByCaller) {
            return NextResponse.json(
              { success: false, error: 'This session belongs to a different owner' },
              { status: 403 }
            )
          }
          const session = await db.taskSession.update({
            where: { sessionId },
            data: {
              status,
              lastSeenAt: new Date(),
              ...(resumeCommand !== undefined ? { resumeCommand } : {}),
            },
            select: SESSION_SELECT,
          })
          return NextResponse.json({ success: true, session })
        }
        throw err
      }
    }
    return ctx.teamScope != null ? await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, task.id as TaskId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope)
      return reconcile(tx)
    }) : await reconcile(prisma)

  } catch (error) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    console.error('[MCP Task Session] POST Error:', error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) return unauthorized()

    const sp = request.nextUrl.searchParams
    const taskId = idFor(Number(sp.get('task_id')))
    const ticketNumber = ticketFor(sp.get('ticket_number'))
    const projectId = idFor(Number(sp.get('project_id')))
    if (taskId === null && ticketNumber === null) {
      return validationError('Provide task_id or ticket_number', 'task_id')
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

    const sessions = await prisma.taskSession.findMany({
      where: { taskId: task.id, ...(ctx.teamScope != null ? { task: { project: (await import("@/utils/controllers/projects/getAllIncludes")).getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } } : {}) },
      select: SESSION_SELECT,
      orderBy: { lastSeenAt: 'desc' },
    })

    return NextResponse.json({ success: true, taskId: task.id, sessions })
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    console.error('[MCP Task Session] GET Error:', error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
