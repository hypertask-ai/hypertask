import type { TeamId } from '@/lib/ids'
import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { agentWithinTeamWhere } from "@/lib/mcp/managementKeyTeamScope"
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { getProjectListingWhere } from '@/utils/controllers/projects/getAllIncludes'
import prisma from '@/lib/prisma'
import type { ProjectListItem } from '@/lib/mcp/operations/projects/operation'
import type { UserContextResponse, UserContextTeam } from '@/lib/mcp/registry/user'
import { useResendVerificationEmail } from '@/hooks/useResendVerificationEmail'

export type { UserContextResponse, UserContextTeam }

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return createUnauthorizedResponse('Invalid or missing authentication token.')
    }

    const user = ctx.user

    const [agentRow, ownedTeams, memberRows, projects, agentsByUser] = await Promise.all([
      ctx.agentId ? prisma.agent.findFirst({
        where: { id: ctx.agentId, userId: user.id, revokedAt: null },
        select: { id: true, displayName: true },
      }) : Promise.resolve(null),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { accountId: true }
      }).then((dbUser) => dbUser?.accountId != null && dbUser.accountId.length > 0 ? prisma.team.findMany({
          where: { googleAccountId: dbUser.accountId, ...(ctx.teamScope != null ? { id: ctx.teamScope.teamId } : {}) },
          select: { id: true, title: true }
        }) : []),
      prisma.member_Team.findMany({
        where: { userId: user.id, status: 'Accepted', ...(ctx.teamScope != null ? { teamId: ctx.teamScope.teamId } : {}) },
        include: {
          team: { select: { id: true, title: true } }
        },
        relationLoadStrategy: 'join',
      }),
      prisma.project.findMany({
      where: {
        status: 'Normal',
        ...getProjectListingWhere(user.id, ctx.agentId, ctx.teamScope),
      },
      select: {
        id: true,
        teamId: true,
        title: true,
        description: true,
        name: true,
        ownerId: true,
        owner: {
          select: {
            id: true,
            email: true,
            displayName: true
          }
        },
        status: true,
        sections: true,
        section: {
          select: {
            id: true,
            section_title: true
          }
        },
        labels: {
          select: {
            id: true,
            value: true
          }
        },
        createdAt: true,
        _count: {
          select: {
            members: true,
            tasks: {
              where: { status: 'Normal' }
            }
          }
        }
      },
      orderBy: { title: 'asc' },
      relationLoadStrategy: 'join',
    }),
      ctx.agentId ? Promise.resolve([]) : prisma.agent.findMany({
      where: { userId: user.id, ...(ctx.teamScope != null ? { ...agentWithinTeamWhere(ctx.teamScope.teamId as TeamId), AND: [{ members: { some: { project: getProjectListingWhere(user.id, ctx.agentId, ctx.teamScope) } } }] } : {}) },
      select: { id: true, displayName: true }
    }),
    ]);

    let agentSummary: {
      id: string;
      displayName: string;
    } | null = null;
    if (agentRow) {
      agentSummary = {
        id: agentRow.id,
        displayName: agentRow.displayName,
      };
    }

    const teamById = new Map<string, UserContextTeam>()
    for (const t of ownedTeams) {
      teamById.set(t.id, { id: t.id, title: t.title ?? undefined })
    }
    for (const row of memberRows) {
      if (row.team) {
        teamById.set(row.team.id, {
          id: row.team.id,
          title: row.team.title ?? undefined
        })
      }
    }

    const agentTeamIds = ctx.agentId ? new Set(projects.map(project => project.teamId)) : null
    const visibleTeams = Array.from(teamById.values()).filter(team => !agentTeamIds || agentTeamIds.has(team.id))
    const teams: UserContextTeam[] = visibleTeams.sort((a, b) =>
      (a.title ?? a.id).localeCompare(b.title ?? b.id)
    )

    const visibleAgents = agentSummary ? [agentSummary] : agentsByUser
    const all_agents = visibleAgents.map(agent => ({
      id: agent.id,
      displayName: agent.displayName
    }))

    const projectList: ProjectListItem[] = projects.map(project => ({
      id: project.id,
      title: project.title || '',
      description: project.description || undefined,
      name: project.name,
      ownerId: project.ownerId,
      owner: project.owner ? {
        id: project.owner.id,
        email: project.owner.email,
        displayName: project.owner.displayName || undefined
      } : undefined,
      memberCount: project._count.members,
      taskCount: project._count.tasks,
      defaultSections: project.sections || [],
      sections: project.section,
      labels: (project.labels || []).map(l => ({
        id: l.id,
        name: l.value || ''
      })),
      status: project.status,
      createdAt: project.createdAt.toISOString(),
    }))

    const response: UserContextResponse = {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName || undefined
      },
      connected_agent: agentSummary,
      teams,
      projects: projectList,
      all_agents,
    }

    return NextResponse.json(response)
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error'
      },
      { status: 500 }
    )
  }

  })(request)
}
