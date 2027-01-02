import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'

import prisma from '@/lib/prisma'
import { namesRealCalendarDay } from '@/lib/mcp/listQuery'
import { parsePositiveInt32 } from '@/lib/mcp/parseInt32Id'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { doneColumnTitles, isDoneColumn } from '@/lib/doneColumns'
import type { AgentId } from '@/lib/ids'
import { columnRole } from '@/lib/mcp/boards/columnRole'

const mcpDoneNameFallback = (title: string) => columnRole(title) === 'done'

function validationError(message: string, field?: string) {
  return NextResponse.json(
    { success: false, error: message, code: 'invalid_field', ...(field ? { field } : {}) },
    { status: 400 }
  )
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

    const sp = request.nextUrl.searchParams
    const parsedProjectId = parsePositiveInt32(sp.get('project_id'))
    if (!parsedProjectId.ok) return validationError(parsedProjectId.message, 'project_id')
    const projectId = parsedProjectId.value
    if (projectId === null) {
      return validationError('project_id is required', 'project_id')
    }
    let since: Date | undefined
    const sinceRaw = sp.get('since')
    if (sinceRaw) {
      const d = new Date(sinceRaw)
      if (Number.isNaN(d.getTime()) || !namesRealCalendarDay(sinceRaw)) return validationError('since must be an ISO date', 'since')
      since = d
    }

    const project = await prisma.project.findFirst({
      relationLoadStrategy: 'join',
      where: { id: projectId, ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: {
        id: true,
        section: {
          where: { deleted: false },
          select: { section_title: true, isDone: true },
        },
      },
    })
    if (!project) {
      return NextResponse.json(
        { success: false, error: 'Project not found or access denied' },
        { status: 404 }
      )
    }

    if (typeof prisma.$queryRaw === 'function') {
      const resolvedDoneTitles = doneColumnTitles(project.section, mcpDoneNameFallback)
      const perAgent = new Map<string, { agentId: AgentId; displayName: string | null; tasksTotal: number; tasksDone: number; tasksOpen: number }>()
      const rows = await prisma.$queryRaw<Array<{ agentId: AgentId; section: string | null; displayName: string | null; count: number }>>(Prisma.sql`
        SELECT
          t."agentId" AS "agentId",
          t."section" AS section,
          a."displayName" AS "displayName",
          COUNT(*)::int AS count
        FROM "Task" t
        LEFT JOIN "Agent" a ON a.id = t."agentId"
        WHERE t."projectId" = ${projectId}
          AND t."agentId" IS NOT NULL
          AND t.status <> 'Deleted'::"Status"
          ${since ? Prisma.sql`AND t."createdAt" >= ${since}` : Prisma.empty}
        GROUP BY t."agentId", t."section", a."displayName"
      `)
      for (const r of rows) {
        if (!r.agentId) continue
        const count = Number(r.count)
        const done = isDoneColumn(r.section, resolvedDoneTitles, mcpDoneNameFallback)
        const existing = perAgent.get(r.agentId) ?? {
          agentId: r.agentId,
          displayName: r.displayName ?? null,
          tasksTotal: 0,
          tasksDone: 0,
          tasksOpen: 0,
        }
        existing.tasksTotal += count
        if (done) existing.tasksDone += count
        else existing.tasksOpen += count
        perAgent.set(r.agentId, existing)
      }
      const fleet = [...perAgent.values()]
        .sort((x, y) => y.tasksDone - x.tasksDone || y.tasksTotal - x.tasksTotal)
      return NextResponse.json({
        success: true,
        projectId,
        agentCount: fleet.length,
        fleet,
      })
    }

    const rows = await prisma.task.groupBy({
      by: ['agentId', 'section'],
      where: {
        projectId,
        agentId: { not: null },
        status: { not: 'Deleted' },
        ...(since ? { createdAt: { gte: since } } : {}),
      },
      _count: { _all: true },
    })

    const resolvedDoneTitles = doneColumnTitles(project.section, mcpDoneNameFallback)
    const perAgent = new Map<string, { agentId: AgentId; tasksTotal: number; tasksDone: number; tasksOpen: number }>()
    for (const r of rows) {
      const agentId = r.agentId as AgentId | null
      if (!agentId) continue
      const count = r._count._all
      const done = isDoneColumn(r.section, resolvedDoneTitles, mcpDoneNameFallback)
      const a = perAgent.get(agentId) ?? { agentId, tasksTotal: 0, tasksDone: 0, tasksOpen: 0 }
      a.tasksTotal += count
      if (done) a.tasksDone += count
      else a.tasksOpen += count
      perAgent.set(agentId, a)
    }

    const agentIds = [...perAgent.keys()]
    const agents = agentIds.length
      ? await prisma.agent.findMany({
          where: { id: { in: agentIds } },
          select: { id: true, displayName: true },
        })
      : []
    const nameById = new Map(agents.map((a) => [a.id, a.displayName]))

    const fleet = [...perAgent.values()]
      .map((a) => ({ ...a, displayName: nameById.get(a.agentId) ?? null }))
      .sort((x, y) => y.tasksDone - x.tasksDone || y.tasksTotal - x.tasksTotal)

    return NextResponse.json({
      success: true,
      projectId,
      agentCount: fleet.length,
      fleet,
    })
  } catch (error) {
    console.error('[MCP Agent Analytics] Error:', error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }

  })(request)
}
