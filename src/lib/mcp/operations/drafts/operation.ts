import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { draftsCreateOperation, draftsListOperation } from '@/lib/mcp/registry/drafts'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { findTaskByIdentifier, validateTaskIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask'
import type { TaskId } from '@/lib/ids'

export interface DraftItem {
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

export interface CreateDraftResponse {
  success: boolean
  draft: DraftItem
  message: string
}

export interface ListDraftsResponse {
  success: boolean
  drafts: DraftItem[]
}

function mapDraftToResponse(draft: any): DraftItem {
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

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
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

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid request body', message: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const parsed = draftsCreateOperation.restRequest.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Validation error', message: parsed.error.issues[0].message },
        { status: 400 }
      )
    }
    const { draft_type, text, ...identifier } = parsed.data

    const validation = validateTaskIdentifier(identifier)
    if (!validation.valid) {
      return NextResponse.json({ success: false, error: validation.error }, { status: 400 })
    }

    const task = await findTaskByIdentifier(
      user,
      identifier,
      ctx.agentId, undefined, ctx.teamScope
    )
    if (!task) {
      return NextResponse.json({ success: false, error: 'Task not found or access denied' }, { status: 404 })
    }

    const draftTypeEnum = draft_type === 'comment' ? 'Comment' as const : 'Description' as const

    return await withIdempotentResponse(
      { request, operation: 'create_draft', ctx, projectId: task.projectId, requestBody: body },
      async () => {
    const existing = await prisma.drafts.findFirst({
      where: {
        taskId: task.id,
        type: draftTypeEnum,
        userId: user.id
      },
      select: { id: true }
    })

    if (existing) {
      const newDraft = await prisma.drafts.update({
        relationLoadStrategy: 'join',
        where: {
          id: existing.id
        },
        data:{
          content: text,
          saved: false,
          updatedAt: new Date(),
        },
        include: {
          task: { select: { ticketNumber: true } },
          user: { select: { id: true, email: true, displayName: true } }
        }
      })
      const response: CreateDraftResponse = {
        success: true,
        draft: mapDraftToResponse(newDraft),
        message: 'Draft updated successfully'
      }

      return NextResponse.json(response, { status: 200 })
    }

    const draft = await prisma.drafts.create({
      relationLoadStrategy: 'join',
      data: {
        taskId: task.id,
        projectId: task.projectId,
        type: draftTypeEnum,
        content: text,
        userId: user.id,
        saved: false
      },
      include: {
        task: { select: { ticketNumber: true } },
        user: { select: { id: true, email: true, displayName: true } }
      }
    })

    const response: CreateDraftResponse = {
      success: true,
      draft: mapDraftToResponse(draft),
      message: 'Draft created successfully'
    }

    return NextResponse.json(response, { status: 201 })
      },
    )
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

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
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

    const { restRequest } = draftsListOperation
    const identifier = restRequest.parse(readQueryParams(restRequest, request.nextUrl.searchParams))

    const validation = validateTaskIdentifier(identifier)
    if (!validation.valid) {
      return NextResponse.json({ success: false, error: validation.error }, { status: 400 })
    }

    const task = await findTaskByIdentifier(
      user,
      identifier,
      ctx.agentId, undefined, ctx.teamScope
    )

    if (!task) {
      return NextResponse.json({ success: false, error: 'Task not found or access denied' }, { status: 404 })
    }

    const drafts = await prisma.drafts.findMany({
      where: { taskId: task.id, userId: user.id, content: { not: "<p></p>" }},
      include: {
        task: { select: { ticketNumber: true } },
        user: { select: { id: true, email: true, displayName: true } }
      },
      orderBy: { updatedAt: 'desc' },
      relationLoadStrategy: 'join',
    })

    const draftList = drafts.map(mapDraftToResponse)

    const response: ListDraftsResponse = {
      success: true,
      drafts: draftList
    }

    return NextResponse.json(response)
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
