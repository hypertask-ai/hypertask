import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import type { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_8786_PICKER_SKIPS_OTHER_AGENTS_FLAG } from '@/lib/flags/definitions/htpr-8786-picker-skips-other-agents'
import { HTPR_8738_PICKER_SKIPS_PARKED_FLAG } from '@/lib/flags/definitions/htpr-8738-picker-skips-parked'
import { HTPR_8896_SKIP_TAKEN_WORK_FLAG } from '@/lib/flags/definitions/htpr-8896-skip-taken-work'
import { priorityScore } from '@/lib/mcp/tasks/priorityScore'
import { otherAgentAssigneeWhere } from '@/lib/mcp/tasks/otherAgentAssignee'
import { hasOpenRecordedBlocker, takenWorkWhere } from '@/lib/mcp/tasks/takenWork'
import { columnRole } from '@/lib/mcp/boards/columnRole'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { loadDoneTitlesByProject } from '@/utils/controllers/notifications/inboxZero'
import { findIdParamOutOfRange, idOutOfRangeMessage, parseSectionFilter } from '@/lib/mcp/listParams'
import { nameMovedTicketKeys } from '@/lib/mcp/tasks/previousTicketNumbers'

const LABEL_ID_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i


const CANDIDATE_LIMIT = 500
const mcpDoneNameFallback = (title: string) => columnRole(title) === 'done'

function parkedSection(title: string): boolean {
  const normalized = ` ${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
  return [' ai review ', ' valentin review ', ' ux sign off ', ' flags '].includes(normalized)
}

function isLabelIdParam(raw: string): boolean {
  return /^\d+$/.test(raw) || LABEL_ID_UUID_RE.test(raw)
}

function parsePositiveInteger(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null

  const value = Number(raw.trim())
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function validationError(message: string) {
  return NextResponse.json(
    {
      success: false,
      error: 'Validation error',
      message,
    },
    { status: 400 }
  )
}

type ClaimableTaskWhereInput = Prisma.TaskWhereInput & {
  taskLease: {
    isNot: {
      expiresAt: { gt: Date }
    }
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
        {
          success: false,
          error: 'Unauthorized. Invalid or missing authentication token.',
        },
        { status: 401 }
      )
    }

    const searchParams = request.nextUrl.searchParams
    const projectIdRaw = searchParams.get('project_id')
    if (projectIdRaw === null) {
      return validationError('project_id is required')
    }

    const projectId = parsePositiveInteger(projectIdRaw)
    if (projectId === null) {
      return validationError('project_id must be a positive integer')
    }

    const limitRaw = searchParams.get('limit')
    const parsedLimit = limitRaw === null ? 10 : parsePositiveInteger(limitRaw)
    if (parsedLimit === null) {
      return validationError('limit must be a positive integer')
    }
    const limit = Math.min(parsedLimit, 50)

    const projectAccessWhere = getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope)
    const project = await prisma.project.findFirst({
      where: {
        id: projectId,
        status: 'Normal',
        ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
      },
      select: {
        id: true,
      },
    })

    if (!project) {
      return NextResponse.json(
        {
          success: false,
          error: 'Project not found or access denied',
        },
        { status: 403 }
      )
    }

    const sectionFilter = parseSectionFilter(searchParams.get('section'))
    const section = sectionFilter.section
    const excludeBlockedParam = searchParams.get('exclude_blocked')
    if (
      excludeBlockedParam !== null &&
      excludeBlockedParam !== 'true' &&
      excludeBlockedParam !== 'false'
    ) {
      return validationError("exclude_blocked must be either 'true' or 'false'")
    }
    const excludeBlocked = excludeBlockedParam === 'true'
    const labelFilters = (searchParams.get('labels') ?? '')
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean)
    const labelIds = labelFilters.filter(isLabelIdParam)
    const labelNames = labelFilters.filter((label) => !isLabelIdParam(label))
    const now = new Date()
    const skipOtherAgents =
      ctx.agentId != null &&
      (await isFeatureEnabled(
        HTPR_8786_PICKER_SKIPS_OTHER_AGENTS_FLAG,
        ctx.user.id,
      ))
    const skipParked =
      sectionFilter.sectionId === undefined &&
      !section &&
      (await isFeatureEnabled(
        HTPR_8738_PICKER_SKIPS_PARKED_FLAG,
        ctx.user.id,
      ))
    const skipTaken = await isFeatureEnabled(
      HTPR_8896_SKIP_TAKEN_WORK_FLAG,
      ctx.user.id,
    )
    const doneTitlesByProject = await loadDoneTitlesByProject(
      [projectId],
      mcpDoneNameFallback
    )
    const projectDoneTitles = doneTitlesByProject.get(projectId)
    const parkedTitles = skipParked
      ? (
          await prisma.section.findMany({
            where: { projectId, deleted: false },
            select: { section_title: true },
          })
        )
          .map((row) => row.section_title)
          .filter(parkedSection)
      : []

    const sectionIdOutOfRange = findIdParamOutOfRange({ section: sectionFilter.sectionId })
    if (sectionIdOutOfRange) return validationError(idOutOfRangeMessage(sectionIdOutOfRange))

    const hiddenTitles = [
      ...(projectDoneTitles ? Array.from(projectDoneTitles) : []),
      ...parkedTitles,
    ]
    const sectionWhere: Prisma.TaskWhereInput =
      sectionFilter.sectionId !== undefined
        ? { sectionId: sectionFilter.sectionId }
        : section
          ? { section }
          : hiddenTitles.length > 0
            ? {
                section: {
                  notIn: hiddenTitles,
                  mode: 'insensitive',
                },
              }
            : {}

    const where: ClaimableTaskWhereInput = {
      projectId,
      status: 'Normal',
      ...sectionWhere,
      ...(labelFilters.length > 0
        ? {
            taskLabels: {
              some: {
                OR: [
                  ...(labelIds.length > 0
                    ? [{ labelId: { in: labelIds } }]
                    : []),
                  ...(labelNames.length > 0
                    ? [{ label: { value: { in: labelNames } } }]
                    : []),
                ],
              },
            },
          }
        : {}),
      taskLease: {
        isNot: {
          expiresAt: { gt: now },
        },
      },
    }
    const claimableWhere: Prisma.TaskWhereInput = {
      ...where,
      ...(ctx.agentId != null && skipOtherAgents
        ? otherAgentAssigneeWhere(ctx.agentId)
        : {}),
      ...(skipParked
        ? {
            waitingOnUserId: null,
            blockerCommentId: null,
          }
        : {}),
      ...(skipTaken ? takenWorkWhere(ctx.agentId ?? null) : {}),
    }

    const tasks = await prisma.task.findMany({
      where: { ...claimableWhere, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: {
        id: true,
        ticketNumber: true,
        title: true,
        section: true,
        waitingOnUserId: true,
        blockerCommentId: true,
        priority: {
          select: {
            Priority_Value: true,
          },
        },
        dueDate: true,
        createdAt: true,
        taskLabels: {
          select: {
            label: {
              select: {
                id: true,
                value: true,
              },
            },
          },
          orderBy: { labelId: 'asc' },
        },
        relatedFromTasks: {
          where: { relationType: 'BlockedBy', targetTask: { status: 'Normal', ...(ctx.teamScope == null ? {} : { project: projectAccessWhere }) } },
          select: {
            targetTask: { select: { status: true, section: true, projectId: true } },
          },
        },
        relatedToTasks: {
          where: { relationType: 'BlockedTo', sourceTask: { status: 'Normal', ...(ctx.teamScope == null ? {} : { project: projectAccessWhere }) } },
          select: {
            sourceTask: { select: { status: true, section: true, projectId: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: CANDIDATE_LIMIT,
    })

    const blockerProjectIds = tasks.flatMap((task) => [
      ...task.relatedFromTasks.map((relation) => relation.targetTask.projectId),
      ...task.relatedToTasks.map((relation) => relation.sourceTask.projectId),
    ])
    const leaveOutBlockers = excludeBlocked || skipTaken
    if (leaveOutBlockers) {
      const blockerDoneTitlesByProject = await loadDoneTitlesByProject(
        blockerProjectIds.filter(
          (blockerProjectId) => !doneTitlesByProject.has(blockerProjectId)
        ),
        mcpDoneNameFallback
      )
      blockerDoneTitlesByProject.forEach((doneTitles, blockerProjectId) => {
        doneTitlesByProject.set(blockerProjectId, doneTitles)
      })
    }

    const candidates = leaveOutBlockers
      ? tasks.filter((task) => !hasOpenRecordedBlocker(task, doneTitlesByProject))
      : tasks

    const rankedTasks = candidates
      .map((task) => ({
        task,
        score: priorityScore(
          task.priority?.Priority_Value,
          task.dueDate,
          now
        ),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.task.createdAt.getTime() - b.task.createdAt.getTime()
      )

    const page = rankedTasks.slice(0, limit).map(({ task, score }) => ({
      id: task.id,
      ticketNumber: task.ticketNumber || undefined,
      title: task.title,
      section: task.section,
      priority: task.priority?.Priority_Value || undefined,
      dueDate: task.dueDate?.toISOString() || undefined,
      score,
      labels: task.taskLabels.map(({ label }) => ({
        id: label.id,
        name: label.value || '',
      })),
    }))
    return NextResponse.json({
      success: true,
      tasks: await nameMovedTicketKeys(ctx.user.id, page),
      total: rankedTasks.length,
    })
  } catch (error) {
    console.error('[MCP] tasks/next', { error })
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
