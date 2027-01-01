import type { AgentId, ProjectId, SectionId, UserId } from '@/lib/ids'
import { internalServerProblem } from '@/lib/api/problemDetails'
import { chatContentScopeWhere } from "@/lib/agents/chatContentScope"
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes"
import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import prisma from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { AGENT_CHAT_SYSTEM_MESSAGES, isAgentChatSystemMessage } from '@/lib/agentRuns/model'
import { broadcastChatSession } from '@/lib/agents/chatBroadcast'
import { listAgentChatActivity } from '@/lib/agents/agentChatActivity'
import { activityContextMessages, asksForAgentActivity } from '@/lib/agents/chatActivityFeed'
import { requireRole } from '@/lib/mcp/agents/scopes'
import { getSectionForTask, validateProjectAccess } from '@/lib/mcp/tasks/services'
import {
  chatTicketProposalSelect,
  parseChatTicketProposal,
  serializeChatTicketProposal,
  type ChatTicketProposalRow,
} from '@/lib/agents/chatTicketProposal'
import { loadAgentTokenChatSession } from '@/lib/agents/chatAccess'
import { agentChatContextPayload, readableAgentChatContextIds } from '@/lib/agents/chatContext'

const MAX_MESSAGE_LENGTH = 8000
const TRANSCRIPT_LIMIT = 50
const ACTIVITY_CONTEXT_LIMIT = 10

function requireAgentToken(ctxAgentId: string | null): NextResponse | null {
  if (ctxAgentId) return null
  return NextResponse.json(
    { success: false, error: 'Agent Chat requires an agent token' },
    { status: 403 }
  )
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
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
    const agentGate = requireAgentToken(ctx.agentId)
    if (agentGate) return agentGate
    const tokenAgentId = ctx.agentId as AgentId

    const { sessionId } = await params
    const access = await loadAgentTokenChatSession({
      principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope },
      sessionId,
      agentId: tokenAgentId,
      select: { userId: true, user: { select: { displayName: true } } },
    })
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error },
        { status: access.status }
      )
    }
    const session = access.session

    const messages = (
      await prisma.chatMessage.findMany({
        where: {
          sessionId: session.id,
          ...(ctx.teamScope != null ? { session: await chatContentScopeWhere({ userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }) } : {}),
          NOT: { role: 'assistant', isDelivered: false, content: { in: [...AGENT_CHAT_SYSTEM_MESSAGES] } },
        },
        orderBy: { createdAt: 'desc' },
        take: TRANSCRIPT_LIMIT,
        select: { id: true, role: true, content: true, context: true, createdAt: true },
      })
    ).reverse()

    const latestMessage = messages[messages.length - 1]
    const needsActivity =
      latestMessage?.role === 'human' &&
      asksForAgentActivity(latestMessage.content)
    const [readableContextIds, activity] = await Promise.all([
      readableAgentChatContextIds(prisma, { userId: ctx.user.id as UserId, agentId: tokenAgentId, teamScope: ctx.teamScope }, messages),
      needsActivity
        ? listAgentChatActivity({
            agentId: tokenAgentId,
            sessionId: session.id,
            userId: ctx.user.id as UserId,
            teamScope: ctx.teamScope,
          })
        : Promise.resolve(null),
    ])
    const normalMessages = messages.map(({ id, role, content, context, createdAt }) => ({
      id,
      role,
      content: readableContextIds.has(id) && role === 'human' ? agentChatContextPayload(content, context).text : content,
      ...(readableContextIds.has(id) && role === 'human' && context ? { context } : {}),
      createdAt,
    }))
    let transcript: Array<Record<string, unknown>> = normalMessages
    if (activity) {
      const activityContext = activityContextMessages(
        activity,
        Math.min(ACTIVITY_CONTEXT_LIMIT, TRANSCRIPT_LIMIT - 1)
      )
      transcript = [
        ...normalMessages.slice(-(TRANSCRIPT_LIMIT - activityContext.length), -1),
        ...activityContext,
        normalMessages[normalMessages.length - 1],
      ]
    }

    return NextResponse.json({
      success: true,
      session: {
        id: session.id,
        userName: session.user.displayName,
      },
      messages: transcript,
    })
  } catch (error: any) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    return internalServerProblem(error, request, 'Failed to load chat messages')
  }

  })(request)
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

const chatMessageBodySchema = z.object({
  text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  replyToMessageId: z.string().trim().optional().catch(undefined),
  proposal: z.unknown().optional(),
})

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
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
    const agentGate = requireAgentToken(ctx.agentId)
    if (agentGate) return agentGate
    const tokenAgentId = ctx.agentId as AgentId

    const { sessionId } = await params
    const rawBody: unknown = await request.json().catch(() => {
      console.warn('[mcp chat] message body is not valid JSON')
      return null
    })
    const parsed = chatMessageBodySchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'text must be 1 to 8000 characters' },
        { status: 400 }
      )
    }
    const { text, replyToMessageId, proposal } = parsed.data
    if (!replyToMessageId) {
      return NextResponse.json(
        { success: false, error: 'replyToMessageId is required' },
        { status: 400 }
      )
    }

    const access = await loadAgentTokenChatSession({
      principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope },
      sessionId,
      agentId: tokenAgentId,
      select: { userId: true },
    })
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error },
        { status: access.status }
      )
    }
    const session = access.session

    const serialize = async ({ id, role, content, createdAt, ticketProposal }: {
      id: string
      role: 'human' | 'assistant'
      content: string
      createdAt: Date
      ticketProposal?: Prisma.ChatTicketProposalGetPayload<{ select: typeof chatTicketProposalSelect }> | null
    }) => {
      if (ctx.teamScope != null && ticketProposal) {
        if (!await prisma.project.findFirst({ where: { id: ticketProposal.targetProjectId, ...projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) }, select: { id: true } }) || ticketProposal.taskId != null && !await prisma.task.findFirst({ where: { id: ticketProposal.taskId, project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) }, select: { id: true } })) throw new TaskTeamScopeError()
      }
      return { id, role, content, createdAt, proposal: serializeChatTicketProposal(ticketProposal as ChatTicketProposalRow | null | undefined) }
    }

    const parsedProposal = parseChatTicketProposal(proposal)
    return await withIdempotentResponse(
      { request, operation: 'reply_chat_message', ctx, projectId: parsedProposal.proposal?.targetProjectId ?? null, requestBody: { sessionId, ...parsed.data } },
      async (keepClaim) => {
    const [target, existing] = await Promise.all([
      prisma.chatMessage.findFirst({
        where: { id: replyToMessageId, sessionId: session.id, role: 'human' },
        select: { id: true },
      }),
      prisma.chatMessage.findUnique({
        relationLoadStrategy: 'join',
        where: { replyToMessageId },
        include: { ticketProposal: { select: chatTicketProposalSelect } },
      }),
    ])
    if (!target) {
      return NextResponse.json(
        { success: false, error: 'replyToMessageId is not a user message in this session' },
        { status: 400 }
      )
    }
    if (existing) {
      if (existing.sessionId !== session.id) {
        return NextResponse.json(
          { success: false, error: 'replyToMessageId already used by another session' },
          { status: 409 }
        )
      }
      if (isAgentChatSystemMessage(existing)) return NextResponse.json({ success: false, error: 'This chat turn is no longer active' }, { status: 409 })
      return NextResponse.json({
        success: true,
        message: await serialize(existing),
        duplicate: true,
      })
    }

    if (parsedProposal.error) {
      return NextResponse.json(
        { success: false, error: parsedProposal.error },
        { status: 400 }
      )
    }
    let proposalData: {
      outcome: string
      ticketTitle: string
      targetProjectId: number
      targetProjectTitle: string
      targetSectionId: number
      targetSectionTitle: string
    } | null = null
    if (parsedProposal.proposal) {
      const requestedProposal = parsedProposal.proposal
      const [roleResult, projectResult, sectionResult] = await Promise.allSettled([
        (async () => requireRole(ctx, 'write'))(),
        (async () => validateProjectAccess(
          requestedProposal.targetProjectId as ProjectId,
          session.userId as UserId,
          ctx.agentId as AgentId | null, ctx.teamScope
        ))(),
        (async () => getSectionForTask(
          requestedProposal.targetProjectId as ProjectId,
          requestedProposal.targetSectionId as SectionId,
          session.userId as UserId
        ))(),
      ])
      const scopeError = settledValue(roleResult)
      if (scopeError) return scopeError
      const projectCheck = settledValue(projectResult)
      if (projectCheck.error) {
        return NextResponse.json(
          { success: false, error: projectCheck.error.message },
          { status: projectCheck.error.status }
        )
      }
      const sectionCheck = settledValue(sectionResult)
      if (sectionCheck.error) {
        return NextResponse.json(
          { success: false, error: sectionCheck.error.message },
          { status: sectionCheck.error.status }
        )
      }
      proposalData = {
        outcome: parsedProposal.proposal.outcome,
        ticketTitle: parsedProposal.proposal.ticketTitle,
        targetProjectId: projectCheck.project.id,
        targetProjectTitle: projectCheck.project.title,
        targetSectionId: sectionCheck.section.id,
        targetSectionTitle: sectionCheck.section.section_title,
      }
    }

    let message
    let createdProposal: Prisma.ChatTicketProposalGetPayload<{
      select: typeof chatTicketProposalSelect
    }> | null = null
    try {
      message = await prisma.$transaction(async (tx) => {
        if (ctx.teamScope != null) {
          await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${session.id} FOR UPDATE`
          if (!await tx.chatSession.findFirst({ where: { id: session.id, ...await chatContentScopeWhere({ userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, tx) }, select: { id: true } })) throw new TaskTeamScopeError()
          if (proposalData) {
            await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${proposalData.targetProjectId} FOR UPDATE`
            if (!await tx.project.findFirst({ where: { id: proposalData.targetProjectId, ...projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) }, select: { id: true } })) throw new TaskTeamScopeError()
          }
        }
        await tx.chatSession.update({ where: { id: session.id }, data: { updatedAt: new Date() }, select: { id: true } })
        if (await tx.chatMessage.findUnique({ where: { replyToMessageId }, select: { id: true } })) throw Object.assign(new Error('Concurrent reply'), { code: 'P2002' })
        const created = await tx.chatMessage.create({
          data: {
            sessionId: session.id,
            content: text,
            role: 'assistant',
            isDelivered: true,
            replyToMessageId,
            authorAgentId: tokenAgentId,
          },
        })
        if (proposalData) {
          createdProposal = await tx.chatTicketProposal.create({
            data: { messageId: created.id, ...proposalData },
            select: chatTicketProposalSelect,
          })
        }
        return created
      }, ctx.teamScope != null ? { isolationLevel: 'Serializable' } : undefined)
    } catch (error: any) {
      if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
      if (error?.code !== 'P2002') throw error
      const existing = await prisma.chatMessage.findUnique({
        relationLoadStrategy: 'join',
        where: { replyToMessageId },
        include: { ticketProposal: { select: chatTicketProposalSelect } },
      })
      if (!existing || existing.sessionId !== session.id) throw error
      if (isAgentChatSystemMessage(existing)) return NextResponse.json({ success: false, error: 'This chat turn is no longer active' }, { status: 409 })
      return NextResponse.json({
        success: true,
        message: await serialize(existing),
        duplicate: true,
      })
    }

    keepClaim()
    if (createdProposal) {
      ;(message as { ticketProposal?: typeof createdProposal }).ticketProposal =
        createdProposal
    }

    await broadcastChatSession(session.id, [session.userId])

    return NextResponse.json({
      success: true,
      message: await serialize(message),
    })
      },
    )
  } catch (error: any) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    return internalServerProblem(error, request, 'Failed to add chat message')
  }

  })(request)
}
