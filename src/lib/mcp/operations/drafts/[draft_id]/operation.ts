import type { TaskId, UserId } from '@/lib/ids'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { agentScopeEnforced, recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { userCanAccessTask } from "@/utils/controllers/tasks/assertTaskAccess"
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { draftsDeleteOperation, draftsUpdateOperation } from '@/lib/mcp/registry/drafts'
import prisma from '@/lib/prisma'

interface DraftResponse {
  id: number
  taskId: TaskId
  ticketNumber?: string
  draftType: string
  text: string
  status: string
  updatedAt: string
  createdBy?: {
    id: number
    email: string
    displayName?: string
  }
}

interface UpdateDraftResponse {
  success: boolean
  draft: DraftResponse
  message: string
}

interface DeleteDraftResponse {
  success: boolean
  message: string
}

async function findDraftWithAccess(draftId: number, userId: UserId) {
  return prisma.drafts.findUnique({
    where: { id: draftId },
    include: {
      task: {
        select: {
          projectId: true,
          ticketNumber: true,
          project: {
            select: {
              ownerId: true,
              members: {
                where: { userId },
                select: { userId: true },
                take: 1
              }
            }
          }
        }
      }
    },
    relationLoadStrategy: "join",
  })
}

function mapDraftToResponse(draft: any): DraftResponse {
  return {
    id: draft.id,
    taskId: draft.taskId,
    ticketNumber: draft.task?.ticketNumber || undefined,
    draftType: draft.type.toLowerCase(),
    text: draft.content,
    status: 'Draft',
    updatedAt: draft.updatedAt instanceof Date ? draft.updatedAt.toISOString() : draft.updatedAt,
    createdBy: draft.user ? {
      id: draft.user.id,
      email: draft.user.email,
      displayName: draft.user.displayName || undefined
    } : undefined
  }
}

export async function PATCH(request: NextRequest, props: { params: Promise<{ draft_id: string }> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;
    const ctx = await validateMcpAuth(request);
    if (!ctx) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized. Invalid or missing authentication token.",
        },
        { status: 401 }
      );
    }
    const user = ctx.user;

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }

    const path = draftsUpdateOperation.restPath.safeParse(params)
    if (!path.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid draft_id', message: path.error.issues[0].message },
        { status: 400 }
      )
    }
    const draftId = path.data.draft_id

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid request body', message: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const parsed = draftsUpdateOperation.restRequest.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: parsed.error.issues[0].message },
        { status: 400 }
      )
    }
    const { text } = parsed.data

    const draft = await findDraftWithAccess(draftId, user.id as UserId)

    if (!draft) {
      return NextResponse.json({ success: false, error: 'Draft not found' }, { status: 404 })
    }

    const project = draft.task.project
    const checkedTaskAccess = Boolean(ctx.agentId && agentScopeEnforced())
    const hasAccess = checkedTaskAccess
      ? await userCanAccessTask(user.id, draft.taskId, ctx.agentId, ctx.teamScope)
      : project.ownerId === user.id || project.members.some((m) => m.userId === user.id)

    if (!hasAccess || (!checkedTaskAccess && ctx.teamScope != null && !await userCanAccessTask(user.id, draft.taskId, ctx.agentId, ctx.teamScope))) {
      return NextResponse.json(
        { success: false, error: 'Permission denied', message: 'You do not have access to this task' },
        { status: 403 }
      )
    }
    recordAgentBoardScopeMiss(draft.task.projectId, "write");

    if (draft.userId !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Permission denied', message: 'You can only update your own drafts' },
        { status: 403 }
      )
    }

    const updatedDraft = await prisma.drafts.update({
      where: { id: draftId, ...(ctx.teamScope == null ? {} : { task: { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } }) },
      data: {
        content: text,
        updatedAt: new Date()
      },
      include: {
        task: { select: { ticketNumber: true } },
        user: { select: { id: true, email: true, displayName: true } }
      },
      relationLoadStrategy: "join",
    })

    const response: UpdateDraftResponse = {
      success: true,
      draft: mapDraftToResponse(updatedDraft),
      message: 'Draft updated successfully'
    }

    return NextResponse.json(response)
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}

export async function DELETE(request: NextRequest, props: { params: Promise<{ draft_id: string }> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const params = await props.params;
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;
    const ctx = await validateMcpAuth(request);
    if (!ctx) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized. Invalid or missing authentication token.",
        },
        { status: 401 }
      );
    }
    const user = ctx.user;

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }

    const path = draftsDeleteOperation.restPath.safeParse(params)
    if (!path.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid draft_id', message: path.error.issues[0].message },
        { status: 400 }
      )
    }
    const draftId = path.data.draft_id

    const draft = await findDraftWithAccess(draftId, user.id as UserId)

    if (!draft) {
      return NextResponse.json({ success: false, error: 'Draft not found' }, { status: 404 })
    }

    const project = draft.task.project
    const checkedTaskAccess = Boolean(ctx.agentId && agentScopeEnforced())
    const hasAccess = checkedTaskAccess
      ? await userCanAccessTask(user.id, draft.taskId, ctx.agentId, ctx.teamScope)
      : project.ownerId === user.id || project.members.some((m) => m.userId === user.id)

    if (!hasAccess || (!checkedTaskAccess && ctx.teamScope != null && !await userCanAccessTask(user.id, draft.taskId, ctx.agentId, ctx.teamScope))) {
      return NextResponse.json(
        { success: false, error: 'Permission denied', message: 'You do not have access to this task' },
        { status: 403 }
      )
    }
    recordAgentBoardScopeMiss(draft.task.projectId, "write");

    if (draft.userId !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Permission denied', message: 'You can only delete your own drafts' },
        { status: 403 }
      )
    }

    await prisma.drafts.delete({ where: { id: draftId, ...(ctx.teamScope == null ? {} : { task: { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } }) } })

    const response: DeleteDraftResponse = {
      success: true,
      message: 'Draft deleted successfully'
    }

    return NextResponse.json(response)
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}
