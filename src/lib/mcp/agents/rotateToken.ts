import type { AgentId, TeamId, UserId } from '@/lib/ids'
import {
  agentTokenCredentialFields,
  checkMcpRateLimit,
  createMcpToken,
  managementAgentTokenScope,
  validateManagementOrSessionAuth,
  validateMcpAuth,
} from '@/lib/mcp/auth'
import { resolveAgentTeamScope } from '@/lib/auth/agentTeamScope'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { REVOKED_AGENT_ROTATION_ERROR } from '@/lib/mcp/agents/lifecycle'
import { hasManagementWritePermission } from '@/lib/mcp/managementPermissions'
import { agentWithinTeamWhere } from '@/lib/mcp/managementKeyTeamScope'
import prisma from '@/lib/prisma'
import { NextRequest, NextResponse } from 'next/server'

type RotateAgentTokenBody = {
  agent_id?: unknown
}

export async function handleRotateAgentTokenRequest(
  request: NextRequest,
  routeAgentId?: string,
  authMode: 'mcp' | 'management' = 'mcp'
): Promise<NextResponse> {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = authMode === 'management'
    ? await validateManagementOrSessionAuth(request, 'write')
    : await validateMcpAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }
  if (ctx.agentId) {
    return NextResponse.json(
      { success: false, error: 'Agents cannot rotate agent tokens' },
      { status: 403 }
    )
  }
  if (
    ctx.management &&
    !hasManagementWritePermission(ctx.management.permissions)
  ) {
    return NextResponse.json(
      {
        success: false,
        error:
          'Management key does not have permission to rotate agent tokens',
      },
      { status: 403 }
    )
  }

  let body: RotateAgentTokenBody = { agent_id: routeAgentId }
  if (routeAgentId === undefined) {
    try {
      body = (await request.json()) as RotateAgentTokenBody
    } catch {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'body',
          'Request body must be valid JSON'
        ),
        { status: 400 }
      )
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'body',
          'Request body must be a JSON object'
        ),
        { status: 400 }
      )
    }
  }

  if (body.agent_id === undefined) {
    return NextResponse.json(
      buildFieldError('missing_field', 'agent_id', 'agent_id is required'),
      { status: 400 }
    )
  }
  if (typeof body.agent_id !== 'string' || !body.agent_id.trim()) {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'agent_id',
        'agent_id must be a non-empty string'
      ),
      { status: 400 }
    )
  }
  const agentId = body.agent_id.trim()
  const agentScope = ctx.management?.teamId
    ? agentWithinTeamWhere(ctx.management.teamId as TeamId)
    : {}

  const agent = await prisma.agent.findFirst({
    where: {
      id: agentId,
      userId: ctx.user.id,
      runtimeType: 'EXTERNAL',
      ...agentScope,
    },
    select: { id: true, revokedAt: true, runtimeGeneration: true, credentialTeamId: true, credentialTeamAccessBinding: true },
  })
  if (!agent) {
    return NextResponse.json(
      { success: false, error: 'Agent not found' },
      { status: 404 }
    )
  }
  if (agent.revokedAt) {
    return NextResponse.json(
      { success: false, error: REVOKED_AGENT_ROTATION_ERROR },
      { status: 409 }
    )
  }

  let teamScope
  try {
    teamScope = managementAgentTokenScope(ctx.management) ?? await resolveAgentTeamScope(ctx.user.id, agent)
  } catch {
    return NextResponse.json(
      { success: false, error: 'Agent team grant is no longer valid' },
      { status: 403 }
    )
  }
  const token = createMcpToken(
    ctx.user.id as UserId,
    ctx.user.email,
    undefined,
    agent.id as AgentId,
    teamScope ?? undefined
  )
  const updated = await prisma.agent.updateMany({
    where: {
      id: agent.id,
      userId: ctx.user.id,
      runtimeType: 'EXTERNAL',
      runtimeGeneration: agent.runtimeGeneration,
      ...agentScope,
    },
    data: {
      ...agentTokenCredentialFields(token),
      mcpTokenExpiresAt: null,
      credentialTeamId: teamScope?.teamId ?? null,
      credentialTeamAccessBinding: teamScope?.accessBinding ?? null,
      runtimeGeneration: { increment: 1 },
    },
  })
  if (updated.count !== 1) {
    return NextResponse.json(
      { success: false, error: 'Agent changed; retry token rotation' },
      { status: 409 }
    )
  }

  return NextResponse.json({
    success: true,
    token,
    message: 'Store this token securely. It will not be shown again.',
  }, { headers: { 'Cache-Control': 'no-store' } })
}
