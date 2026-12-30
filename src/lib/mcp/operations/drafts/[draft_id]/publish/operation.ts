import type { UserId } from '@/lib/ids'
import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { agentScopeEnforced, recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { userCanAccessTask } from "@/utils/controllers/tasks/assertTaskAccess"
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { draftsPublishOperation } from '@/lib/mcp/registry/drafts'
import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { createCommentService } from '@/utils/controllers/comments/createCommentService'
import {
  persistUrlsForComment,
  persistUrlsForDescription,
} from '@/utils/controllers/urls/extractUrlsFromContent'
import { signSession, SESSION_COOKIE } from '@/lib/auth/session'
import { slimUserForCookie } from '@/lib/auth/slimUserCookie'

interface PublishDraftResponse {
  success: boolean
  message: string
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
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
                take: 1,
              },
            },
          },
        },
      }
    },
    relationLoadStrategy: "join",
  })
}

export async function POST(request: NextRequest, props: { params: Promise<{ draft_id: string }> }) {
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
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;
    const user = ctx.user;

    if (!user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      )
    }

    const path = draftsPublishOperation.restPath.safeParse(params)
    if (!path.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid draft_id', message: path.error.issues[0].message },
        { status: 400 }
      )
    }
    const draftId = path.data.draft_id

    const [draftRead, userRead] = await Promise.allSettled([
      (async () => findDraftWithAccess(draftId, user.id as UserId))(),
      (async () => prisma.user.findUnique({
        where: { id: user.id },
        select: { id: true, email: true, displayName: true, photoURL: true }
      }))(),
    ])
    const draft = settledValue(draftRead)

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
        { success: false, error: 'Permission denied', message: 'You can only publish your own drafts' },
        { status: 403 }
      )
    }

    const taskId = draft.taskId
    const taskTicketNumber = draft.task.ticketNumber || `Task #${taskId}`

    if (draft.type === 'Comment') {
      const taskWithOwner = await prisma.task.findUnique({
        where: { id: taskId, project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
        select: { userId: true }
      })

      if (!taskWithOwner) {
        return NextResponse.json({ success: false, error: 'Task not found' }, { status: 404 })
      }

      const userObj = settledValue(userRead)

      if (!userObj) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 })
      }

      const comment = await createCommentService({
        text: draft.content,
        kind: ctx.agentId ? 'qa' : undefined,
        creatorId: user.id,
        taskId: taskId,
        ownerId: taskWithOwner.userId,
        currentUser: userObj,
        agentId: ctx.agentId || undefined,
        teamScope: ctx.teamScope,
      })

      await persistUrlsForComment(draft.content, taskId, comment.id, 'POST', [], { userId: user.id, agentId: ctx.agentId, teamScope: ctx.teamScope })

      const response: PublishDraftResponse = {
        success: true,
        message: `Draft published - comment added to ${taskTicketNumber}`
      }

      return NextResponse.json(response)
    }

    if (draft.type === 'Description') {
      const userObj = settledValue(userRead)

      if (!userObj) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 })
      }

      const baseUrl = process.env.NEXT_PUBLIC_BASEURL
        || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000')

      const userCookie = JSON.stringify(slimUserForCookie({
        id: userObj.id,
        email: userObj.email,
        displayName: userObj.displayName,
        photoURL: userObj.photoURL ?? undefined
      }))
      const sessionToken = signSession({ id: userObj.id, email: userObj.email, ...(ctx.agentId ? { agentId: ctx.agentId } : {}), teamScope: ctx.teamScope, agentTokenGeneration: ctx.agentTokenGeneration })
      const authCookieHeader = `nookies_user=${encodeURIComponent(userCookie)}; ${SESSION_COOKIE}=${sessionToken}`

      const singleResponse = await fetch(`${baseUrl}/api/tasks/single`, {
        method: 'PUT',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Cookie: authCookieHeader
        },
        body: JSON.stringify({
          newTask: {
            id: taskId,
            description: draft.content
          },
          ...(ctx.agentId ? { agentId: ctx.agentId } : {})
        })
      })

      if (!singleResponse.ok) {
        const errorData = await singleResponse.json().catch(() => ({ message: 'Failed to update task description' }))
        return NextResponse.json(
          { success: false, error: errorData.message || `Failed to publish: ${singleResponse.status}` },
          { status: singleResponse.status }
        )
      }

      await persistUrlsForDescription(draft.content, taskId, [], { userId: user.id, agentId: ctx.agentId, teamScope: ctx.teamScope })

      const response: PublishDraftResponse = {
        success: true,
        message: `Draft published - description updated for ${taskTicketNumber}`
      }

      return NextResponse.json(response)
    }

    return NextResponse.json(
      { success: false, error: 'Unknown draft type' },
      { status: 400 }
    )
  } catch (error) {
    if (error instanceof AgentWritingError) return NextResponse.json({ success: false, error: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 })
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }

  })(request)
}
