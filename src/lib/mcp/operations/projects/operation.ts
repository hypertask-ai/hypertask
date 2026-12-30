import type { TeamId } from "@/lib/ids";
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { parseSortOrderParam } from '@/lib/mcp/listParams'

import { getProjectListingWhere } from '@/utils/controllers/projects/getAllIncludes'
import { anyStatusMarker } from '@/lib/db/softDeleteReads'
import prisma from '@/lib/prisma'
import {
  normalizeTaskStatus,
  parseNumericCursor,
  projectRows,
} from '@/lib/mcp/listQuery'
import { PROJECT_LIST_FIELDS } from '@/lib/mcp/projects/readFields'
import { readListQuery } from '@/lib/mcp/readListQuery'
import { rejectUnknownFields } from '@/lib/mcp/rejectUnknownFields'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { projectsListOperation, type ListProjectsResponse } from '@/lib/mcp/registry/projects-list'

export interface ProjectLabel {
  id: string
  name: string
  color?: string
}

export interface ProjectListItem {
  id: number
  title: string
  description?: string
  name: string
  uniqueIdentifier?: string
  ownerId: number
  owner?: {
    id: number
    email: string
    displayName?: string
  }
  memberCount: number
  taskCount: number
  defaultSections: string[]
  sections: { id: number; section_title: string }[]
  labels: ProjectLabel[]
  status: 'Normal' | 'Archive' | 'Deleted'
  createdAt: string
  teamId?: TeamId | null
}

export type { ListProjectsResponse }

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
          error: 'Unauthorized. Invalid or missing authentication token.'
        },
        { status: 401 }
      )
    }
    const user = ctx.user;
    const searchParams = request.nextUrl.searchParams

    const parsedListQuery = readListQuery(searchParams)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const unknownFields = rejectUnknownFields(listQuery?.fields ?? [], PROJECT_LIST_FIELDS, request)
    if (unknownFields) return unknownFields
    const rawStatus = listQuery?.filter.status ?? searchParams.get('status')
    const status = rawStatus ? normalizeTaskStatus(rawStatus) : null
    if (rawStatus && !status) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'filter.status must be open, Normal, Archive, or Deleted',
        },
        { status: 400 },
      )
    }
    const search = listQuery?.query || searchParams.get('search') || undefined
    const pagination = projectsListOperation.restRequest.safeParse(readQueryParams(projectsListOperation.restRequest, searchParams))
    if (!pagination.success) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: pagination.error.issues[0].message },
        { status: 400 },
      )
    }
    const { limit, offset } = pagination.data
    const sortBy = projectsListOperation.sortField.safeParse(listQuery?.sortBy || searchParams.get('sort_by') || 'title')
    const legacySortOrder = parseSortOrderParam(searchParams.get('sort_order'), 'asc')
    if (!legacySortOrder) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'sort_order must be asc or desc' },
        { status: 400 },
      )
    }
    const sortOrder = listQuery?.sortOrder ?? legacySortOrder
    const cursorId = listQuery?.cursor ? parseNumericCursor(listQuery.cursor) : null
    if (listQuery?.cursor && cursorId === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'cursor must be a previous nextCursor value',
          code: 'invalid_field',
          field: 'cursor',
        },
        { status: 400 },
      )
    }

    if (!sortBy.success) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'sort must be title or createdAt; boards do not track update times' },
        { status: 400 },
      )
    }
    if (sortOrder !== 'asc' && sortOrder !== 'desc') {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'sort_order must be asc or desc' },
        { status: 400 },
      )
    }
    if (listQuery?.filter.updated_since) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: 'filter.updated_since is not supported; boards do not track update times' },
        { status: 400 },
      )
    }

    const where: Prisma.ProjectWhereInput = {
      status: status ?? 'Normal',
      ...(status === 'Deleted' ? anyStatusMarker : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { name: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          } satisfies Prisma.ProjectWhereInput
        : {}),
    }
    const orderBy: Prisma.ProjectOrderByWithRelationInput = { [sortBy.data]: sortOrder }

    const [total, projects] = await Promise.all([
      prisma.project.count({
      where: { ...where, AND: [getProjectListingWhere(user.id, ctx.agentId, ctx.teamScope)] },
    }),
      prisma.project.findMany({
      where: { ...where, AND: [getProjectListingWhere(user.id, ctx.agentId, ctx.teamScope)] },
      select: {
        id: true,
        title: true,
        description: true,
        name: true,
        uniqueIdentifier: true,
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
        teamId: true,
        _count: {
          select: {
            members: true,
            tasks: {
              where: {
                status: 'Normal'
              }
            }
          }
        }
      },
      orderBy: [orderBy, { id: 'asc' as const }],
      take: limit,
      skip: cursorId ? 1 : offset,
      ...(cursorId ? { cursor: { id: cursorId } } : {}),
      relationLoadStrategy: 'join',
    }),
    ]);

    projects.forEach(project => recordAgentBoardScopeMiss(project.id, "read"));
    const projectList: ProjectListItem[] = projects.map(project => ({
      id: project.id,
      title: project.title || '',
      description: project.description || undefined,
      name: project.name,
      uniqueIdentifier: project.uniqueIdentifier || undefined,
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
    projectList.forEach((row, index) => {
      row.teamId = projects[index].teamId as TeamId | null ?? null
    })

    const response: ListProjectsResponse = {
      success: true,
      projects: (listQuery?.fields.length
        ? projectRows(projectList, listQuery.fields)
        : projectList),
      total,
      limit,
      offset: cursorId ? 0 : offset,
      nextCursor: projects.length === limit ? String(projects[projects.length - 1].id) : null,
    }

    return NextResponse.json(response)
  } catch (error) {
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
