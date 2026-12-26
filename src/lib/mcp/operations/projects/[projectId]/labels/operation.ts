import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, readMcpRouteJsonBody as readJsonBody } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import prisma from '@/lib/prisma'
import type { ProjectId } from '@/lib/ids'
import { validateProjectAccess } from '@/lib/mcp/tasks/services'
import { broadcastBoardChange } from '@/lib/realtime/server'

import { readListQuery, tryApplyCollectionQuery } from '@/lib/mcp/readListQuery'

export async function GET(request: NextRequest, props: { params: Promise<{ projectId: ProjectId | string }> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.',
        'invalid_token'
      )
    }
    const user = ctx.user;
    const projectId = parseInt(String(params.projectId), 10)
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'project_id must be a positive integer',
          details: { field: 'project_id', code: 'invalid_format' },
        },
        { status: 400 }
      )
    }

    const access = await validateProjectAccess(projectId, user.id, ctx.agentId, ctx.teamScope)
    if (access.error) {
      return NextResponse.json(
        { success: false, error: access.error.message },
        { status: access.error.status }
      )
    }

    const labels = await prisma.label.findMany({
      where: { projectId },
      select: { id: true, value: true },
      orderBy: { value: 'asc' },
    })
    const mapped = labels.map((label) => ({ id: label.id, name: label.value || '' }))

    const parsedListQuery = readListQuery(
      request.nextUrl.searchParams,
    )
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const projected = listQuery
      ? tryApplyCollectionQuery(mapped, listQuery, { searchFields: ['name'] })
      : null
    if (projected && !projected.ok) return projected.error

    return NextResponse.json({
      success: true,
      projectId,
      labels: projected?.value.items ?? mapped,
      nextCursor: projected?.value.nextCursor ?? null,
    })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list labels',
      },
      { status: 500 }
    )
  }

  })(request)
}

export async function POST(request: NextRequest, props: { params: Promise<{ projectId: ProjectId | string }> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.',
        'invalid_token'
      )
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal
    const user = ctx.user;
    const projectId = parseInt(String(params.projectId), 10)
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'project_id must be a positive integer',
          details: { field: 'project_id', code: 'invalid_format' },
        },
        { status: 400 }
      )
    }

    const access = await validateProjectAccess(projectId, user.id, ctx.agentId, ctx.teamScope)
    if (access.error) {
      return NextResponse.json(
        {
          success: false,
          error: access.error.message,
        },
        { status: access.error.status }
      )
    }

    const parsedBody = await readJsonBody<{ name?: unknown }>(request)
    if (!parsedBody.ok) return parsedBody.response
    const body = parsedBody.body
    const { name } = body

    if (!name || typeof name !== 'string') {
      return NextResponse.json(
        {
          success: false,
          error: 'name is required and must be a non-empty string',
          details: { field: 'name', code: 'missing_field' },
        },
        { status: 400 }
      )
    }

    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'name must not be empty',
          details: { field: 'name', code: 'invalid_value' },
        },
        { status: 400 }
      )
    }

    if (trimmedName.length > 100) {
      return NextResponse.json(
        {
          success: false,
          error: 'name must not exceed 100 characters',
          details: { field: 'name', code: 'max_length_exceeded' },
        },
        { status: 400 }
      )
    }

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

    void broadcastBoardChange(projectId, { originUserId: user.id })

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
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
      },
      { status: 500 }
    )
  }

  })(request)
}
