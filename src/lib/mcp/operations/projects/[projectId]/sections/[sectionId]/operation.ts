import type { AgentId, ProjectId, SectionId, UserId } from '@/lib/ids'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { parseInt32IdOrNaN } from '@/lib/mcp/parseInt32Id'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/mcp/agents/scopes'

import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { updateSection, deleteSection } from '@/lib/mcp/sections/services'
import { broadcastBoardChange } from '@/lib/realtime/server'

type SectionWriteContext = McpAuthContext & { user: { id: UserId }; agentId: AgentId | null }

export interface SectionListItem {
  id: number
  section_title: string
  name?: string
  projectId: ProjectId | number
  visibility: boolean
  deleted: boolean
  ranking: string
  autoAssign: number | string | null
  taskCount: number
}

export async function PATCH(
  request: NextRequest,
  props: { params: Promise<Record<'projectId' | 'sectionId', string>> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request) as SectionWriteContext | null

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
    const sectionId = parseInt32IdOrNaN(params.sectionId) as SectionId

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

    if (isNaN(sectionId) || sectionId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'sectionId must be a positive integer',
          details: { field: 'sectionId', code: 'invalid_format' },
          code: 'invalid_field'
        },
        { status: 400 }
      )
    }

    let body: {
      title?: string
      move_after_section_id?: number
      is_done?: boolean | null
      auto_assign?: number | string | null
    }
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

    const title = typeof body?.title === 'string' ? body.title.trim() : undefined
    const moveAfterSectionId =
      body?.move_after_section_id != null
        ? parseInt32IdOrNaN(body.move_after_section_id) as SectionId
        : undefined

    const isDoneProvided = typeof body === 'object' && body !== null && 'is_done' in body
    const isDone = isDoneProvided ? body.is_done ?? null : undefined
    const autoAssignProvided =
      typeof body === 'object' && body !== null && 'auto_assign' in body
    const autoAssign = autoAssignProvided ? body.auto_assign ?? null : undefined

    if (isDoneProvided && isDone !== null && typeof isDone !== 'boolean') {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'is_done must be a boolean or null',
          details: { field: 'is_done', code: 'invalid_type' }
        },
        { status: 400 }
      )
    }

    if (
      autoAssignProvided &&
      autoAssign !== null &&
      !(
        (typeof autoAssign === 'number' && !Number.isNaN(parseInt32IdOrNaN(autoAssign))) ||
        (typeof autoAssign === 'string' && autoAssign.trim().length > 0)
      )
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'auto_assign must be a positive user ID, agent ID, or null',
          details: { field: 'auto_assign', code: 'invalid_type' }
        },
        { status: 400 }
      )
    }

    if (!title && moveAfterSectionId == null && !isDoneProvided && !autoAssignProvided) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'At least one of title, move_after_section_id, is_done or auto_assign must be provided',
          details: { field: 'body', code: 'missing_fields' }
        },
        { status: 400 }
      )
    }

    if (title !== undefined && title.length > 200) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'title must be between 1 and 200 characters',
          details: { field: 'title', code: 'invalid_length' }
        },
        { status: 400 }
      )
    }

    if (moveAfterSectionId != null && (isNaN(moveAfterSectionId) || moveAfterSectionId <= 0)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'move_after_section_id must be a positive integer',
          details: { field: 'move_after_section_id', code: 'invalid_type' }
        },
        { status: 400 }
      )
    }

    const result = await updateSection({
      projectId,
      sectionId,
      userId: user.id,
      title: title || undefined,
      moveAfterSectionId,
      isDone,
      autoAssign
    }, ctx.agentId, ctx.teamScope)

    if (!result.success) {
      const payload: Record<string, unknown> = { success: false, error: result.error }
      if (result.message) payload.message = result.message
      if (result.details) payload.details = result.details
      return NextResponse.json(payload, { status: result.status })
    }

    const taskCount = await prisma.task.count({
      where: {
        projectId,
        section: result.section.section_title,
        status: 'Normal',
        project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope),
      }
    })

    void broadcastBoardChange(projectId, { originUserId: user.id as UserId })

    return NextResponse.json(
      {
        success: true,
        section: {
          ...result.section,
          taskCount,
          ...({ name: result.section.section_title })
        },
        message: 'Section updated successfully'
      },
      { status: 200 }
    )
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
        message: 'An unexpected error occurred while updating the section'
      },
      { status: 500 }
    )
  }

  })(request)
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<Record<'projectId' | 'sectionId', string>> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request) as SectionWriteContext | null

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
    const sectionId = parseInt32IdOrNaN(params.sectionId) as SectionId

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

    if (isNaN(sectionId) || sectionId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'sectionId must be a positive integer',
          details: { field: 'sectionId', code: 'invalid_format' },
          code: 'invalid_field'
        },
        { status: 400 }
      )
    }

    const result = await deleteSection({
      projectId,
      sectionId,
      userId: user.id
    }, ctx.agentId, ctx.teamScope)

    if (!result.success) {
      const payload: Record<string, unknown> = { success: false, error: result.error }
      if (result.message) payload.message = result.message
      return NextResponse.json(payload, { status: result.status })
    }

    void broadcastBoardChange(projectId, { originUserId: user.id as UserId })

    return NextResponse.json(
      { success: true, message: result.message },
      { status: 200 }
    )
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
        message: 'An unexpected error occurred while deleting the section'
      },
      { status: 500 }
    )
  }

  })(request)
}
