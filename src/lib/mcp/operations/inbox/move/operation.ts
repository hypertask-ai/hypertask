import type { ProjectId, TaskId, UserId } from '@/lib/ids'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams'
import { parseInt32Id } from '@/lib/mcp/parseInt32Id'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { validateMcpAuth } from '@/lib/mcp/auth'
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import { validateProjectMemberIds } from '@/lib/mcp/tasks/services'
import { ensureTaskMovedToInbox } from '@/lib/taskCardActions/inboxState'

interface MoveToInboxBody {
  task_id?: number | null
  ticket_number?: string | null
  unique_index?: number | null
  project_id?: number | null
  user_id?: number
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }
    const roleRefusal = await requireAgentWriteRole(ctx)
    if (roleRefusal) return roleRefusal

    let body: MoveToInboxBody
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const { task_id, ticket_number, unique_index, project_id, user_id } = body

    if (typeof user_id !== 'number' || parseInt32Id(user_id) === null) {
      return NextResponse.json(
        { success: false, error: 'user_id (positive integer) is required - the member whose inbox receives the task.' },
        { status: 400 }
      )
    }

    const idCount = [!!task_id, !!ticket_number, !!unique_index].filter(Boolean).length
    if (idCount === 0) {
      return NextResponse.json(
        { success: false, error: 'Either task_id, ticket_number, or (project_id + unique_index) must be provided' },
        { status: 400 }
      )
    }
    if (idCount > 1) {
      return NextResponse.json(
        { success: false, error: 'Cannot provide multiple task identification methods. Use one of: task_id, ticket_number, or (project_id + unique_index)' },
        { status: 400 }
      )
    }
    if (unique_index != null && !project_id) {
      return NextResponse.json(
        { success: false, error: 'project_id is required when using unique_index' },
        { status: 400 }
      )
    }

    const outOfRange = findIdParamOutOfRange({ user_id })
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
        { status: 400 }
      )
    }

    const task = await findTaskByIdentifier(
      ctx.user,
      {
        task_id: task_id ?? null,
        ticket_number: ticket_number ?? null,
        unique_index: unique_index ?? null,
        project_id: project_id ?? null,
      },
      ctx.agentId, undefined, ctx.teamScope
    )
    if (!task) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      )
    }

    const memberCheck = await validateProjectMemberIds(task.projectId, [user_id])
    if (memberCheck.error) {
      return NextResponse.json(
        { success: false, error: memberCheck.error.message },
        { status: memberCheck.error.status }
      )
    }
    if (memberCheck.invalidIds.length > 0) {
      return NextResponse.json(
        { success: false, error: `User ${user_id} is not a member of this project and cannot receive the task in their inbox.` },
        { status: 400 }
      )
    }

    const payload = {
      taskId: task.id as TaskId,
      userId: user_id as UserId,
      projectId: task.projectId as ProjectId,
      type: 'TaskMovedToInbox',
      fromUserId: user_id,
    }
    await ensureTaskMovedToInbox(
      { userId: user_id as UserId, taskId: task.id as TaskId, projectId: task.projectId as ProjectId },
      payload,
    )

    return NextResponse.json({
      success: true,
      message: 'Task moved to inbox',
      taskId: task.id,
      userId: user_id,
    })
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}
