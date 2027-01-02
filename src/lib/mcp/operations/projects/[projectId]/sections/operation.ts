import type { AgentId, ProjectId, SectionId, UserId } from '@/lib/ids'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { parseInt32IdOrNaN } from '@/lib/mcp/parseInt32Id'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/mcp/agents/scopes'

import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import prisma from '@/lib/prisma'
import { createSection } from '@/lib/mcp/sections/services'
import { broadcastBoardChange } from '@/lib/realtime/server'
import { describeSectionCreateIssue, sectionsCreateOperation, sectionsListOperation } from '@/lib/mcp/registry/management'
import type { CreateSectionSuccessResponse, ListSectionsResponse } from '@/lib/mcp/registry/management'
import { SECTION_LIST_FIELDS } from '@/lib/mcp/projects/readFields'
import { rejectUnknownFields } from '@/lib/mcp/rejectUnknownFields'
import { COLLECTION_FILTER_KEYS } from '@/lib/mcp/listQuery'
import { readListQuery, tryApplyCollectionQuery } from '@/lib/mcp/readListQuery'

export interface SectionListItem {
  id: number
  section_title: string
  name?: string
  projectId: ProjectId
  visibility: boolean
  deleted: boolean
  ranking: string
  isDone: boolean | null
  autoAssign: number | string | null
  taskCount: number
}

export type { CreateSectionSuccessResponse, ListSectionsResponse }

export async function POST(request: NextRequest, props: { params: Promise<Record<'projectId', string>> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)

    if (!ctx) {
      return NextResponse.json(
        {
          success: false,
          error: 'Authentication error',
          message: 'Invalid or expired JWT token'
        },
        { status: 401 }
      )
    }
    if (ctx.agentId) {
      const roleError = await requireRole(ctx, 'write')
      if (roleError) return roleError
    }
    const user = ctx.user;
    const projectId = parseInt32IdOrNaN(params.projectId) as ProjectId

    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'projectId must be a positive integer',
          details: { field: 'projectId', code: 'invalid_format' },
          code: 'invalid_field'
        },
        { status: 400 }
      )
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'Invalid request body',
          details: { field: 'body', code: 'invalid_json' }
        },
        { status: 400 }
      )
    }

    const input = sectionsCreateOperation.restRequest.safeParse(body)
    if (!input.success) {
      const { message, field, code } = describeSectionCreateIssue(input.error)
      return NextResponse.json(
        { success: false, error: 'Validation error', message, details: { field, code } },
        { status: 400 }
      )
    }
    const { title, after_section_id: afterSectionId } = input.data as { title: string; after_section_id?: SectionId }

    return await withIdempotentResponse(
      { request, operation: 'create_section', ctx, projectId, requestBody: body },
      async (keepClaim) => {
    const result = await createSection(
      {
        projectId,
        title,
        userId: user.id as UserId,
        afterSectionId,
      },
      ctx.agentId as AgentId | null, ctx.teamScope
    )

    if (!result.success) {
      const errorPayload: Record<string, unknown> = {
        success: false,
        error: result.error
      }
      if (result.message) errorPayload.message = result.message
      if (result.details) errorPayload.details = result.details
      return NextResponse.json(errorPayload, { status: result.status })
    }

    keepClaim()
    const section = result.section
    const taskCount = await prisma.task.count({
      where: {
        projectId,
        section: section.section_title,
        status: 'Normal',
        project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
      }
    })

    void broadcastBoardChange(projectId, { originUserId: user.id as UserId })

    return NextResponse.json(
      {
        success: true,
        section: {
          id: section.id,
          section_title: section.section_title,
          ...({ name: section.section_title }),
          projectId: section.projectId,
          visibility: section.visibility,
          deleted: section.deleted,
          ranking: section.ranking,
          isDone: section.isDone ?? null,
          autoAssign: null,
          taskCount
        },
        message: 'Section created successfully'
      },
      { status: 200 }
    )
      },
    )
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
        message: 'An unexpected error occurred while creating the section'
      },
      { status: 500 }
    )
  }

  })(request)
}

export async function GET(request: NextRequest, props: { params: Promise<Record<'projectId', string>> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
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
    const projectId = parseInt32IdOrNaN(params.projectId) as ProjectId

    if (isNaN(projectId)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid project ID',
          code: 'invalid_field'
        },
        { status: 400 }
      )
    }

    const project = await prisma.project.findFirst({
      where: {
        id: projectId,
        status: 'Normal',
        ...getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
      },
      select: {
        id: true
      }
    })

    if (!project) {
      return NextResponse.json(
        {
          success: false,
          error: 'Project not found or access denied'
        },
        { status: 404 }
      )
    }

    const searchParams = request.nextUrl.searchParams
    const { include_hidden: includeHidden } = sectionsListOperation.restRequest.parse({ include_hidden: searchParams.get('include_hidden') })

    const parsedListQuery = readListQuery(searchParams, COLLECTION_FILTER_KEYS)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery
    const unknownFields = rejectUnknownFields(listQuery?.fields ?? [], SECTION_LIST_FIELDS, request)
    if (unknownFields) return unknownFields

    const where: any = {
      projectId,
      deleted: false
    }

    if (!includeHidden) {
      where.visibility = true
    }

    const [sections, groupedCounts] = await Promise.all([
      prisma.section.findMany({
        where,
        select: {
          id: true,
          section_title: true,
          projectId: true,
          visibility: true,
          deleted: true,
          ranking: true,
          isDone: true,
          autoAssignUserId: true,
          autoAssignAgentId: true
        },
        orderBy: {
          ranking: 'asc'
        }
      }),
      prisma.task.groupBy({
        by: ['section'],
        where: {
          projectId,
          status: 'Normal',
            project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
        },
        _count: {
          _all: true
        }
      })
    ])

    const countsBySection = new Map<string, number>(
      groupedCounts.map((row) => [row.section, row._count._all] as const)
    )

    const sectionList: SectionListItem[] = sections.map((section) => ({
      id: section.id,
      section_title: section.section_title,
      ...({ name: section.section_title }),
      projectId: section.projectId as ProjectId,
      visibility: section.visibility,
      deleted: section.deleted,
      ranking: section.ranking,
      isDone: section.isDone,
      autoAssign: section.autoAssignAgentId ?? section.autoAssignUserId ?? null,
      taskCount: countsBySection.get(section.section_title) ?? 0
    }))

    const projected = listQuery
      ? tryApplyCollectionQuery(sectionList, listQuery, {
          searchFields: ['section_title'],
        })
      : null
    if (projected && !projected.ok) return projected.error
    const response: ListSectionsResponse = {
      success: true,
      sections: projected?.value.items ?? sectionList,
      projectId,
      nextCursor: projected?.value.nextCursor ?? null,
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
