import type { ProjectId, AgentId, UserId } from '@/lib/ids'
import { internalServerProblem } from '@/lib/api/problemDetails'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { parseInt32IdOrNaN } from '@/lib/mcp/parseInt32Id'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, readMcpRouteJsonBody as readJsonBody } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import prisma from '@/lib/prisma'
import { validateProjectAccess } from '@/lib/mcp/tasks/services'
import { broadcastBoardChange } from '@/lib/realtime/server'

import { describeLabelNameIssue, labelsCreateOperation, type ListLabelsResponse } from '@/lib/mcp/registry/management'
import { parseLimitParam } from '@/lib/mcp/operations/tasks/queryHelpers'
import { LABEL_LIST_FIELDS } from '@/lib/mcp/projects/readFields'
import { rejectUnknownFields } from '@/lib/mcp/rejectUnknownFields'
import { COLLECTION_FILTER_KEYS } from '@/lib/mcp/listQuery'
import { readListQuery, tryApplyCollectionQuery } from '@/lib/mcp/readListQuery'

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

export async function GET(request: NextRequest, props: { params: Promise<Record<'projectId', string>> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.'
      )
    }
    const user = ctx.user;
    const projectId = parseInt32IdOrNaN(params.projectId)
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'project_id must be a positive integer',
          details: { field: 'project_id', code: 'invalid_format' },
          code: 'invalid_field',
        },
        { status: 400 }
      )
    }

    const access = await validateProjectAccess(projectId as ProjectId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope)
    if (access.error) {
      return NextResponse.json(
        { success: false, error: access.error.message },
        { status: access.error.status }
      )
    }

    const searchParams = request.nextUrl.searchParams
    const parsedLimit = parseLimitParam(searchParams)
    if (!parsedLimit.ok) return parsedLimit.response
    const parsedListQuery = readListQuery(searchParams, COLLECTION_FILTER_KEYS)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const unknownFields = rejectUnknownFields(listQuery?.fields ?? [], LABEL_LIST_FIELDS, request)
    if (unknownFields) return unknownFields

    const labels = await prisma.label.findMany({
      where: { projectId },
      select: { id: true, value: true },
      orderBy: { value: 'asc' },
    })
    const mapped = labels.map((label) => ({ id: label.id, name: label.value || '' }))

    const projected = listQuery
      ? tryApplyCollectionQuery(mapped, listQuery, { searchFields: ['name'] })
      : null
    if (projected && !projected.ok) return projected.error

    return NextResponse.json({
      success: true,
      projectId,
      labels: projected?.value.items ?? mapped,
      nextCursor: projected?.value.nextCursor ?? null,
    } satisfies ListLabelsResponse)
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request, 'Failed to list labels')
  }

  })(request)
}

export async function POST(request: NextRequest, props: { params: Promise<Record<'projectId', string>> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.'
      )
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal
    const user = ctx.user;
    const projectId = parseInt32IdOrNaN(params.projectId)
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'project_id must be a positive integer',
          details: { field: 'project_id', code: 'invalid_format' },
          code: 'invalid_field',
        },
        { status: 400 }
      )
    }

    const [accessResult, parsedBodyResult] = await Promise.allSettled([
      validateProjectAccess(projectId as ProjectId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope),
      readJsonBody<{ name?: unknown }>(request),
    ])
    const access = settledValue(accessResult)
    if (access.error) {
      return NextResponse.json(
        {
          success: false,
          error: access.error.message,
        },
        { status: access.error.status }
      )
    }

    const parsedBody = settledValue(parsedBodyResult)
    if (!parsedBody.ok) return parsedBody.response
    const input = labelsCreateOperation.restRequest.safeParse(parsedBody.body)
    if (!input.success) {
      const { message, code } = describeLabelNameIssue(input.error, parsedBody.body.name)
      return NextResponse.json(
        { success: false, error: message, details: { field: 'name', code } },
        { status: 400 }
      )
    }
    const { name: trimmedName } = input.data

    return await withIdempotentResponse(
      { request, operation: 'create_label', ctx, projectId, requestBody: parsedBody.body },
      async () => {
    const existing = await prisma.label.findFirst({
      where: {
        projectId,
        value: trimmedName,
      },
    })

    if (existing) {
      return NextResponse.json(
        {
          success: false,
          error: `Label "${trimmedName}" already exists in this project`,
          details: { field: 'name', code: 'duplicate' },
        },
        { status: 400 }
      )
    }

    const label = await prisma.label.create({
      data: {
        value: trimmedName,
        projectId,
      },
    })

    void broadcastBoardChange(projectId as ProjectId, { originUserId: user.id as UserId })

    return NextResponse.json(
      {
        success: true,
        label: {
          id: label.id,
          name: label.value || trimmedName,
        },
        message: `Label "${trimmedName}" created successfully`,
      },
      { status: 201 }
    )
      },
    )
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request)
  }

  })(request)
}
