import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import {
  getTeamAgentPresence,
  TeamAgentPresenceNotFoundError,
} from '@/lib/mcp/agents/presence'
import type { AgentId, TeamId, UserId } from '@/lib/ids'
import prisma from '@/lib/prisma'

function unauthorized() {
  return NextResponse.json(
    {
      success: false,
      error: 'Unauthorized. Invalid or missing authentication token.',
    },
    { status: 401 }
  )
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await validateMcpAuth(request)
    if (!ctx) return unauthorized()

    const teamId = request.nextUrl.searchParams.get('team_id')?.trim()
    if (!teamId) {
      return NextResponse.json(
        { success: false, error: 'team_id is required' },
        { status: 400 }
      )
    }

    if (ctx.teamScope != null && teamId !== ctx.teamScope.teamId) {
      return NextResponse.json({ success: false, error: 'Team not found' }, { status: 404 })
    }

    const [dbUser, team, membership] = await Promise.all([
      prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: {
          id: true,
          email: true,
          displayName: true,
          accountId: true,
        },
      }),
      prisma.team.findUnique({
        where: { id: teamId },
        select: { id: true, googleAccountId: true },
      }),
      prisma.member_Team.findFirst({
        where: {
          userId: ctx.user.id,
          teamId,
          status: 'Accepted',
        },
        select: { id: true },
      }),
    ])

    if (!dbUser) {
      return NextResponse.json(
        {
          success: false,
          error: 'Not found',
          message: 'User not found',
        },
        { status: 404 }
      )
    }

    if (!team) {
      return NextResponse.json(
        {
          success: false,
          error: 'Not found',
          message: 'Team not found',
          details: { field: 'team_id', code: 'not_found' },
        },
        { status: 404 }
      )
    }

    const ownsTeam =
      dbUser.accountId != null &&
      dbUser.accountId === team.googleAccountId

    if (!membership && !ownsTeam) {
      return NextResponse.json(
        {
          success: false,
          error: 'Forbidden',
          message: 'User cannot view agent presence for this team',
          details: { field: 'team_id', code: 'forbidden' },
        },
        { status: 403 }
      )
    }

    const agents = await getTeamAgentPresence(team.id as TeamId, { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, { teamVerified: true })
    return NextResponse.json({ success: true, agents })
  } catch (error) {
    if (error instanceof TeamAgentPresenceNotFoundError) {
      return NextResponse.json(
        {
          success: false,
          error: 'Not found',
          message: 'Team not found',
          details: { field: 'team_id', code: 'not_found' },
        },
        { status: 404 }
      )
    }

    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}
