import type { AgentId, ProjectId, UserId } from '@/lib/ids'
import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { openWebhookSigningKey, sealWebhookSigningKey, webhookSigningKeyHint } from '@/lib/webhooks/signingKeyStore'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import type { z } from 'zod'

import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import {
  WEBHOOK_EVENT_DEFINITIONS,
  WEBHOOK_EVENTS,
  parseWebhookEventSelection,
} from '@/lib/mcp/webhooks/events'
import { assertSafeWebhookTarget } from '@/lib/mcp/webhooks/ssrfGuard'
import {
  AgentWebhookInputError,
  manageAgentWebhook,
} from '@/lib/agentWebhooks/management'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import {
  agentWebhookIdSchema,
  agentWebhookOperation,
  boardWebhookOperations,
  type BoardWebhook,
} from '@/lib/mcp/registry/webhooks'

const MAX_SUBS_PER_PROJECT = 20

function startQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    const promise = run()
    promise.catch(() => {})
    return promise
  } catch (error) {
    const rejected = Promise.reject(error)
    rejected.catch(() => {})
    return rejected
  }
}

function targetAgentId(value: unknown, sessionAgentId: string | null | undefined): AgentId | null {
  const requested = agentWebhookIdSchema.safeParse(value)
  if (!requested.success) return null
  return requested.data === 'self' ? sessionAgentId as AgentId | null | undefined ?? null : requested.data as AgentId
}

function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
}

function firstIssueError({ issues: [issue] }: z.ZodError) {
  return validationError(issue.message, String(issue.code === 'unrecognized_keys' ? issue.keys[0] : issue.path[0]))
}

function maskSecret(secret: string): string {
  return webhookSigningKeyHint(secret)
}

function serialize(sub: {
  id: string
  projectId: ProjectId | null
  url: string
  secret: string
  events: string[]
  active: boolean
  createdAt: Date
  lastDeliveryAt: Date | null
  lastDeliveryOk: boolean | null
}): BoardWebhook {
  return {
    id: sub.id,
    projectId: sub.projectId,
    url: sub.url,
    events: sub.events,
    active: sub.active,
    secretHint: maskSecret(sub.secret),
    createdAt: sub.createdAt.toISOString(),
    lastDeliveryAt: sub.lastDeliveryAt ? sub.lastDeliveryAt.toISOString() : null,
    lastDeliveryOk: sub.lastDeliveryOk,
  }
}

export async function GET(request: NextRequest) {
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

    const requestedAgentId = request.nextUrl.searchParams.get('agent_id')
    if (requestedAgentId) {
      const agentId = targetAgentId(requestedAgentId, ctx.agentId)
      if (!agentId || (ctx.agentId && ctx.agentId !== agentId)) {
        return NextResponse.json(
          { success: false, error: 'agent_id must identify the calling agent' },
          { status: 403 }
        )
      }
      try {
        return NextResponse.json(
          await manageAgentWebhook({
            userId: ctx.user.id as UserId,
            principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope },
            agentId,
            action: 'get',
          })
        )
      } catch (error) {
        if (error instanceof AgentWebhookInputError) {
          return NextResponse.json(
            { success: false, error: error.message, field: error.field },
            { status: error.status }
          )
        }
        throw error
      }
    }

    const { restRequest } = boardWebhookOperations.list
    const query = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams))
    if (!query.success) return firstIssueError(query.error)
    const projectId = query.data.project_id

    const subsPromise = startQuery(() => prisma.webhookSubscription.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    }))

    const project = await prisma.project.findFirst({
      where: { id: projectId, ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { id: true },
    })
    if (!project) {
      return NextResponse.json(
        { success: false, error: 'Project not found or access denied' },
        { status: 404 }
      )
    }

    const subs = await subsPromise as (Awaited<typeof subsPromise>[number] & { projectId: ProjectId | null })[]

    return NextResponse.json({
      success: true,
      projectId,
      availableEvents: WEBHOOK_EVENTS,
      eventDefinitions: WEBHOOK_EVENT_DEFINITIONS,
      subscriptions: subs.map(serialize),
    })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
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
      return NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 })
    }


    if (body.agent_id !== undefined) {
      const agentId = targetAgentId(body.agent_id, ctx.agentId)
      if (!agentId || (ctx.agentId && ctx.agentId !== agentId)) {
        return NextResponse.json(
          { success: false, error: 'agent_id must identify the calling agent' },
          { status: 403 }
        )
      }
      const parsed = agentWebhookOperation.restRequest.safeParse(body)
      if (!parsed.success) return firstIssueError(parsed.error)
      const { action } = parsed.data
      try {
        const result = await manageAgentWebhook({
          userId: ctx.user.id as UserId,
          principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope },
          agentId,
          action,
          url: body.url,
          events: body.events,
          projectId: body.project_id === undefined ? undefined : body.project_id,
          active: body.active,
          deliveryId: body.delivery_id,
          authHeaderName: body.auth_header_name,
          authHeaderValue: body.auth_header_value,
          bearerSecret: body.bearer_secret,
          clearAuthHeader: body.clear_auth_header,
        })
        return NextResponse.json(
          result,
          { status: action === 'configure' || action === 'rotate' ? 201 : 202 }
        )
      } catch (error) {
        if (error instanceof AgentWebhookInputError) {
          return NextResponse.json(
            { success: false, error: error.message, field: error.field },
            { status: error.status }
          )
        }
        throw error
      }
    }

    const parsed = boardWebhookOperations.create.restRequest.safeParse(body)
    if (!parsed.success) return firstIssueError(parsed.error)
    const { project_id: projectId, url } = parsed.data
    const safe = await assertSafeWebhookTarget(url)
    if (!safe.ok) {
      return validationError(safe.reason, 'url')
    }

    const parsedEvents = parseWebhookEventSelection(parsed.data.events)
    if (!parsedEvents.ok) {
      return NextResponse.json(
        {
          success: false,
          error: parsedEvents.error,
          code: 'invalid_field',
          field: 'events',
          allowed_values: WEBHOOK_EVENTS,
        },
        { status: 400 }
      )
    }
    const events = parsedEvents.events

    const existingCountPromise = startQuery(() => prisma.webhookSubscription.count({ where: { projectId } }))

    const project = await prisma.project.findFirst({
      where: { id: projectId, ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { id: true },
    })
    if (!project) {
      return NextResponse.json(
        { success: false, error: 'Project not found or access denied' },
        { status: 404 }
      )
    }

    return await withIdempotentResponse(
      {
        request,
        operation: 'create_webhook',
        ctx,
        projectId,
        requestBody: body,
        seal: (created) => ({ ...created, secret: sealWebhookSigningKey(String(created.secret)) }),
        open: (created) => ({ ...created, secret: openWebhookSigningKey(String(created.secret)) }),
      },
      async () => {
    const existingCount = await existingCountPromise
    if (existingCount >= MAX_SUBS_PER_PROJECT) {
      return validationError(
        `A board may have at most ${MAX_SUBS_PER_PROJECT} webhook subscriptions`,
        'project_id'
      )
    }

    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex')
    const sub = await prisma.webhookSubscription.create({
      data: {
        projectId,
        url,
        secret: sealWebhookSigningKey(secret),
        events,
        supportsUnassignedEvent: true,
        createdById: ctx.user.id,
        agentId: ctx.agentId ?? null,
        createdByAgentId: ctx.agentId ?? null,
      },
    })

    return NextResponse.json(
      { success: true, subscription: serialize(sub as typeof sub & { projectId: ProjectId | null }), secret },
      { status: 201 }
    )
      },
    )
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}

export async function DELETE(request: NextRequest) {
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

    const requestedAgentId = request.nextUrl.searchParams.get('agent_id')
    if (requestedAgentId) {
      const agentId = targetAgentId(requestedAgentId, ctx.agentId)
      if (!agentId || (ctx.agentId && ctx.agentId !== agentId)) {
        return NextResponse.json(
          { success: false, error: 'agent_id must identify the calling agent' },
          { status: 403 }
        )
      }
      try {
        return NextResponse.json(
          await manageAgentWebhook({
            userId: ctx.user.id as UserId,
            principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope },
            agentId,
            action: 'delete',
          })
        )
      } catch (error) {
        if (error instanceof AgentWebhookInputError) {
          return NextResponse.json(
            { success: false, error: error.message, field: error.field },
            { status: error.status }
          )
        }
        throw error
      }
    }

    const { restRequest } = boardWebhookOperations.delete
    const query = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams))
    if (!query.success) return firstIssueError(query.error)
    const { id } = query.data

    const agentSubscription = await prisma.agentWebhookSubscription.findUnique({
      relationLoadStrategy: 'join',
      where: { id },
      select: { id: true, agentId: true, agent: { select: { userId: true } } },
    })
    if (agentSubscription) {
      const allowed =
        agentSubscription.agent.userId === ctx.user.id &&
        (!ctx.agentId || ctx.agentId === agentSubscription.agentId)
      if (!allowed) {
        return NextResponse.json(
          { success: false, error: 'Subscription not found or access denied' },
          { status: 404 }
        )
      }
      try {
        await manageAgentWebhook({ userId: ctx.user.id as UserId, agentId: agentSubscription.agentId as AgentId, action: 'delete', principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope } })
      } catch (error) {
        if (error instanceof AgentWebhookInputError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
        throw error
      }
      return NextResponse.json({ success: true, deleted: id })
    }

    const result = await prisma.webhookSubscription.deleteMany({
      where: { id, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
    })
    if (result.count === 0) {
      return NextResponse.json(
        { success: false, error: 'Subscription not found or access denied' },
        { status: 404 }
      )
    }

    return NextResponse.json({ success: true, deleted: id })
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
