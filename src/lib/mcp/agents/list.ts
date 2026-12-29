import {
  checkMcpRateLimit,
  validateManagementOrSessionAuth,
  validateMcpAuth,
} from '@/lib/mcp/auth'
import { hasManagementReadPermission } from '@/lib/mcp/managementPermissions'
import type { TeamId, UserId } from '@/lib/ids'
import prisma from '@/lib/prisma'
import { NextRequest, NextResponse } from 'next/server'
import {
  listOwnedAgents,
  type AgentManagementDatabase,
} from './ownedAgents'
import { AGENT_LISTING_REFUSAL, isAgentTokenCaller } from './agentListingRefusal'
import { readListQuery, tryApplyCollectionQuery } from '@/lib/mcp/readListQuery'

export async function handleListAgentsRequest(
  request: NextRequest,
  authMode: 'mcp' | 'management' = 'mcp'
): Promise<NextResponse> {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = authMode === 'management'
    ? await validateManagementOrSessionAuth(request, 'read')
    : await validateMcpAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) {
    if (authMode === 'management' && (await isAgentTokenCaller(request))) {
      return NextResponse.json(
        { success: false, error: AGENT_LISTING_REFUSAL },
        { status: 403 }
      )
    }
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
      { success: false, error: AGENT_LISTING_REFUSAL },
      { status: 403 }
    )
  }
  if (
    ctx.management &&
    !hasManagementReadPermission(ctx.management.permissions)
  ) {
    return NextResponse.json(
      {
        success: false,
        error: 'Management key does not have permission to list agents',
      },
      { status: 403 }
    )
  }

  const agents = await listOwnedAgents(
    prisma as unknown as AgentManagementDatabase,
    ctx.user.id as UserId,
    ctx.management?.teamId as TeamId | undefined,
    { teamBound: true }
  )

  const parsedListQuery = readListQuery(
    request.nextUrl.searchParams,
  )
  if (parsedListQuery.error) return parsedListQuery.error
  const listQuery = parsedListQuery.listQuery
  if (!listQuery) {
    return NextResponse.json({ success: true, agents })
  }
  const projected = tryApplyCollectionQuery(
    agents,
    listQuery,
    { searchFields: ['display_name', 'id'] },
  )
  if (!projected.ok) return projected.error
  return NextResponse.json({
    success: true,
    agents: projected.value.items,
    total: projected.value.total,
    nextCursor: projected.value.nextCursor,
  })
}
