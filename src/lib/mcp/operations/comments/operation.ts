import { getMcpSkillContext } from '@/lib/mcp/skills/context'
import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { agentWritingPolicyEnabled, enforceAgentWriting } from '@/lib/agents/writingEnforcement'
import { isPlanLimitReachedError, planLimitResponse } from '@/lib/planLimits';
import { IdempotencyAccessError ,
  IdempotencyInProgressError,
  withIdempotency,
} from "@/lib/mcp/idempotency/idempotencyStore"
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, mcpRouteUnauthorizedResponse as mcpUnauthorizedResponse, readMcpRouteJsonBody as readJsonBody } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { withPublicWaitingActivities } from '@/lib/tasks/redactWaitingActivities'

import { overlayDurableAgentDisplayName } from '@/lib/agents/publicAgent'
import type { ProjectId, UserId } from '@/lib/ids'
import { getMcpSessionAgentSummary, mapVisibleMcpAgent, mcpVisibleAgentSelect } from '@/lib/mcp/agents'
import { withActivityMetadata } from '@/lib/mcp/comments/activityMetadata'
import prisma from '@/lib/prisma'
import {
  buildMcpImageUrls,
  persistUrlsForComment,
} from '@/utils/controllers/urls/extractUrlsFromContent'
import { convertPlainTextMentionsToHtml, resolveTextMentions } from '@/utils/controllers/comments/processMentions'
import { createCommentService } from '@/utils/controllers/comments/createCommentService'
import { AgentInvocationNotPendingError } from '@/utils/controllers/comments/agentInvocationCorrelation'
import { findTaskByIdentifier, taskIdentifierErrorResponse, validateTaskIdentifier } from '@/lib/mcp/tasks/resolveTask'
import { broadcastTaskComment } from '@/lib/realtime/server'
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml'
import { extractTipTapContent } from '@/utils/helperFunctions/multiPages'
import { normalizeBlockHtml } from '@/lib/mcp/normalizeBlockHtml'
import { formatRichTextInput } from '@/utils/helperFunctions/markdownToHtml'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { hasVisibleContent } from '@/lib/mcp/comments/contentPresence'
import { requireRole } from '@/lib/mcp/agents/scopes'
import { RefusalError, ServerError } from '@/lib/api/refusal'

import { buildMcpTaskUrl } from '@/lib/mcp/boards/links'
import {
  commentReactionInclude,
  mapMcpCommentReaction,
  reactionAgentIds,
  type VisibleReactionAgents,
} from '@/lib/mcp/comments/reactionResponse'
import { loadVisibleReactionAgents } from '@/lib/mcp/comments/visibleReactionAgents'
import { routeComment } from './agentChatterRouting'
import { AGENT_LOG_NOTE, AGENT_LOG_NO_FILES, prepareAgentLogEntry, writeAgentLogEntry, type AgentLogPrincipal } from './agentLog'
import { refuseNonMembers, resolveCommentMentions } from './commentMentions'
import type { AddCommentRequest, AddCommentResponse, CommentItem, ListCommentsResponse } from './types'
import { validateAddComment } from './validateAddComment'
import {
  assertKnownProjectionFields,
  ListQueryParseError,
  parseNumericCursor,
  parseUpdatedSince,
  projectRows,
} from '@/lib/mcp/listQuery'
import { readListQuery } from '@/lib/mcp/readListQuery'

export type {
  AddCommentRequest,
  AddCommentResponse,
  CommentItem,
  ListCommentsResponse,
  McpMentionInput,
} from './types'

const commentInclude = (userId: UserId | number, projectId: ProjectId | number) => ({
  creator: {
    select: {
      id: true,
      email: true,
      displayName: true
    }
  },
  agent: {
    select: mcpVisibleAgentSelect(userId, projectId),
  },
  attachments: {
    select: {
      id: true,
      fileName: true,
      fileType: true,
      fileSize: true,
      fileSource: true
    }
  },
  reactions: commentReactionInclude
})

function mapCommentToResponse(
  comment: any,
  userId: UserId | number,
  projectId: ProjectId | number,
  includeActivity = false,
  reactionAgents: VisibleReactionAgents = new Map()
): CommentItem {
  const agent = mapVisibleMcpAgent(comment.agent, userId, projectId)
  const agentVisible = !comment.agent ? !comment.agentDisplayName : Boolean(agent)
  const agentDisplayName = agentVisible
    ? comment.agentDisplayName
    : 'Private agent'
  const mappedComment: CommentItem = {
    id: comment.id,
    text: comment.text,
    commentText: comment.commentText || comment.text,
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt?.toISOString() ?? null,
    kind: comment.kind ?? null,
    editedBy: comment.editedByUserId != null
      ? {
          userId: comment.editedByUserId,
          agentId: comment.editedByAgentId && reactionAgents.has(comment.editedByAgentId) ? comment.editedByAgentId : null,
          ...(comment.editedByAgentId ? { isAgent: true as const } : {})
        }
      : null,
    creatorId: comment.creatorId || undefined,
    creator: comment.creator ? {
      id: comment.creator.id,
      email: comment.creator.email,
      displayName: comment.creator.displayName || undefined
    } : undefined,
    ...(agent ? { agent } : {}),
    ...(agentDisplayName
      ? { agent_display_name: agentDisplayName }
      : {}),
    attachments: comment.attachments.map((a: any) => ({
      id: a.id,
      fileName: a.fileName || '',
      fileType: a.fileType,
      fileSize: a.fileSize ? (typeof a.fileSize === 'string' ? parseInt(a.fileSize) || 0 : a.fileSize) : 0,
      fileSource: a.fileSource || ''
    })),
    reactions: comment.reactions.map((reaction: Parameters<typeof mapMcpCommentReaction>[0]) =>
      mapMcpCommentReaction(reaction, reactionAgents)
    )
  }

  if (!includeActivity) return mappedComment

  return withActivityMetadata(mappedComment, comment.activity)
}

function applyDurableCommentAttribution<T extends object>(
  mapped: T,
  comment: any,
  userId: UserId | number,
  projectId: ProjectId | number
): T {
  return overlayDurableAgentDisplayName(mapped, {
    hasAgentRow: Boolean(comment.agent),
    visibleAgent: mapVisibleMcpAgent(comment.agent, userId, projectId),
    storedDisplayName: comment.agentDisplayName,
  })
}

type AgentLogEntry = { principal: AgentLogPrincipal; text: string }

class AgentLogUnavailableError extends ServerError {}

class AgentLogBoardMemberError extends RefusalError {
  constructor(message: string) {
    super({ status: 403, reason: 'forbidden', message })
  }
}

const COMMENT_LIST_FIELDS = [
  'id',
  'text',
  'commentText',
  'createdAt',
  'editedAt',
  'editedBy',
  'kind',
  'creatorId',
  'creator',
  'agent',
  'agent_display_name',
  'attachments',
  'reactions',
] as const

const COMMENT_LIST_ACTIVITY_FIELDS = ['type', 'activity'] as const

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return await mcpUnauthorizedResponse(request)
    }
    const user = ctx.user;
    const searchParams = request.nextUrl.searchParams
    const taskId = searchParams.get('task_id') ? parseInt(searchParams.get('task_id')!) : null
    const ticketNumber = searchParams.get('ticket_number') || undefined
    const uniqueIndexParam = searchParams.get('unique_index')
    const uniqueIndex = uniqueIndexParam ? (isNaN(parseInt(uniqueIndexParam)) ? null : parseInt(uniqueIndexParam)) : null
    const projectId = searchParams.get('project_id') ? parseInt(searchParams.get('project_id')!) : null
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100)
    const offset = Math.max(parseInt(searchParams.get('offset') || '0'), 0)
    const requestedSortOrder = searchParams.get('sort_order')
    const sortOrder = requestedSortOrder || 'desc'
    const includeActivity = searchParams.get('include_activity') === 'true'

    const parsedListQuery = readListQuery(searchParams)
    if (parsedListQuery.error) return parsedListQuery.error
    const listQuery = parsedListQuery.listQuery

    const validation = validateTaskIdentifier({ task_id: taskId, ticket_number: ticketNumber, unique_index: uniqueIndex, project_id: projectId })
    if (!validation.valid) {
      return NextResponse.json(
        {
          success: false,
          error: validation.error
        },
        { status: 400 }
      )
    }

    const task = await findTaskByIdentifier(
      user,
      {
        task_id: taskId,
        ticket_number: ticketNumber,
        unique_index: uniqueIndex,
        project_id: projectId,
      },
      ctx.agentId, undefined, ctx.teamScope
    )

    if (!task) {
      return NextResponse.json(
        {
          success: false,
          error: 'Task not found or access denied'
        },
        { status: 404 }
      )
    }

    const commentWhere: Prisma.CommentWhereInput = includeActivity
      ? { taskId: task.id }
      : { taskId: task.id, activity: { equals: Prisma.DbNull } }
    if (ctx.teamScope != null) commentWhere.task = { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) }
    if (listQuery?.query) {
      commentWhere.text = { contains: listQuery.query, mode: 'insensitive' }
    }
    if (listQuery?.filter.updated_since) {
      const since = parseUpdatedSince(listQuery.filter.updated_since)
      if (!since) {
        return NextResponse.json(
          {
            success: false,
            error: 'Validation error',
            message: 'filter.updated_since must be an ISO datetime',
          },
          { status: 400 },
        )
      }
      commentWhere.createdAt = { gte: since }
    }

    const COMMENT_SORT_FIELDS = ['createdAt', 'id'] as const
    if (listQuery?.sortBy && !COMMENT_SORT_FIELDS.includes(listQuery.sortBy as 'createdAt' | 'id')) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'sort must be createdAt or id',
        },
        { status: 400 },
      )
    }
    try {
      assertKnownProjectionFields(
        listQuery?.fields ?? [],
        includeActivity
          ? [...COMMENT_LIST_FIELDS, ...COMMENT_LIST_ACTIVITY_FIELDS]
          : COMMENT_LIST_FIELDS,
        includeActivity ? undefined : 'type and activity need include_activity',
      )
    } catch (error) {
      if (error instanceof ListQueryParseError) {
        return NextResponse.json(
          {
            success: false,
            error: 'Validation error',
            message: error.message,
          },
          { status: 400 },
        )
      }
      throw error
    }
    const cursorId = listQuery?.cursor ? parseNumericCursor(listQuery.cursor) : null
    if (listQuery?.cursor && cursorId === null) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation error',
          message: 'cursor must be a previous nextCursor value',
        },
        { status: 400 },
      )
    }

    const sortField = listQuery?.sortBy === 'id' ? 'id' : 'createdAt'
    const effectiveSortOrder = requestedSortOrder
      ? (requestedSortOrder as 'asc' | 'desc')
      : listQuery?.sortOrder ?? (sortOrder as 'asc' | 'desc')
    const pageLimit = listQuery?.limit ?? limit

    const [total, comments] = await Promise.all([
      prisma.comment.count({
        where: commentWhere
      }),
      prisma.comment.findMany({
        where: commentWhere,
        include: commentInclude(user.id, task.projectId),
        relationLoadStrategy: 'join',
        orderBy: [
          { [sortField]: effectiveSortOrder },
          { id: effectiveSortOrder },
        ],
        take: pageLimit,
        skip: cursorId ? 1 : offset,
        ...(cursorId ? { cursor: { id: cursorId } } : {}),
      }),
    ])

    const [
      visibleComments,
      reactionAgents,
      agentActivity,
      skillContext,
    ] = await Promise.all([
      includeActivity
        ? withPublicWaitingActivities(comments, user.id, task.projectId)
        : comments,
      loadVisibleReactionAgents(
        [...new Set([
          ...reactionAgentIds(comments),
          ...comments.flatMap((comment) => comment.editedByAgentId ? [comment.editedByAgentId] : [])
        ])],
        user.id,
        task.projectId
      ),
      includeActivity
        ? import('@/lib/agentRuns/taskAgentLog').then(({ loadTaskAgentLog }) => loadTaskAgentLog({
            taskId: task.id,
            userId: user.id,
            callerAgentId: ctx.agentId,
            teamScope: ctx.teamScope,
            limit: pageLimit,
          }))
        : undefined,
      getMcpSkillContext(ctx, task.projectId, comments.filter(comment => comment.activity == null).map(comment => comment.text)),
    ])

    const commentList: CommentItem[] = visibleComments.map((comment) =>
      mapCommentToResponse(comment, user.id, task.projectId, includeActivity, reactionAgents)
    ).map((mapped, index) =>
      applyDurableCommentAttribution(
        mapped,
        visibleComments[index],
        user.id,
        task.projectId
      )
    )

    const response: ListCommentsResponse = {
      success: true,
      skill_context: skillContext,
      comments: (listQuery?.fields.length
        ? projectRows(commentList, listQuery.fields)
        : commentList),
      total,
      limit: pageLimit,
      offset: cursorId ? 0 : offset,
      nextCursor: comments.length === pageLimit ? String(comments[comments.length - 1].id) : null,
      ...(agentActivity ? { agent_activity: agentActivity } : {}),
    }

    return NextResponse.json(response)
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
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

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return await mcpUnauthorizedResponse(request)
    }
    if (ctx.agentId) {
      const scopeError = await requireRole(ctx, 'write')
      if (scopeError) return scopeError
    }
    const user = ctx.user;
    const parsedBody = await readJsonBody<AddCommentRequest>(request)
    if (!parsedBody.ok) return parsedBody.response
    const body = parsedBody.body
    const validated = await validateAddComment({ body, agentId: ctx.agentId, headers: request.headers })
    if (!validated.ok) return validated.response
    const { dryRun, kind, hasImageAttachments, clientIdempotencyKey, idempotencyBody, identifiers } = validated
    const { text, content_type, images, has_attachments, reply_to_comment_id, reply_to_invocation_id } = body

    const task = await findTaskByIdentifier(
      user,
      identifiers,
      ctx.agentId, undefined, ctx.teamScope
    )

    if (!task) {
      return NextResponse.json(
        {
          ...buildFieldError(
            'not_found',
            'task_id/ticket_number',
            'Task not found or access denied'
          ),
          ...(dryRun && { valid: false })
        },
        { status: 404 }
      )
    }

    const taskWithOwner = await prisma.task.findUnique({
      where: { id: task.id, project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
      select: { userId: true, projectId: true, uniqueIndex: true }
    })

    if (!taskWithOwner) {
      return NextResponse.json(
        {
          ...buildFieldError('not_found', 'task_id/ticket_number', 'Task not found'),
          ...(dryRun && { valid: false })
        },
        { status: 404 }
      )
    }

    const mentionResolution = await resolveCommentMentions({
      mentionInputs: body.mentions,
      projectId: taskWithOwner.projectId,
      userId: user.id,
      dryRun,
    })
    if (!mentionResolution.ok) return mentionResolution.response
    const { mentions } = mentionResolution

    const userObj = await prisma.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        email: true,
        displayName: true,
        photoURL: true
      }
    })

    if (!userObj) {
      return NextResponse.json(
        {
          ...buildFieldError('not_found', 'user_id', 'User not found'),
          ...(dryRun && { valid: false })
        },
        { status: 404 }
      )
    }

    let sanitizedText = formatRichTextInput(
      text.trim().replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
      content_type
    )

    if (mentions && mentions.length > 0) {
      sanitizedText = convertPlainTextMentionsToHtml(sanitizedText, mentions)
    }

    sanitizedText = await resolveTextMentions(
      sanitizedText,
      taskWithOwner.projectId,
      user.id,
    )
    sanitizedText = await inlineAgentImagesForUser(sanitizeRichHtml(sanitizedText), user.id, { inlineImages: body.inline_images, attachments: images?.map((url: string) => ({ url })) })
    sanitizedText = normalizeBlockHtml(sanitizedText)

    if (!hasVisibleContent(sanitizedText) && (images?.length ?? 0) === 0 && !hasImageAttachments && has_attachments !== true) {
      return NextResponse.json(
        {
          ...buildFieldError('missing_field', 'text', 'Comment text is required'),
          ...(dryRun && { valid: false })
        },
        { status: 400 }
      )
    }

    const textMentionIds = extractTipTapContent(sanitizedText).mentions.map((id) => parseInt(id, 10))
    if (textMentionIds.length > 0) {
      const refusal = await refuseNonMembers({
        field: 'text',
        memberIds: textMentionIds,
        projectId: taskWithOwner.projectId,
        dryRun,
      })
      if (refusal) return refusal
    }

    const writingPolicy = await agentWritingPolicyEnabled(user.id)
    if (kind && writingPolicy) await enforceAgentWriting(user.id, ctx.agentId, { text: sanitizedText })
    const agentLogPrincipal = ctx.agentId
      ? {
          userId: user.id,
          agentId: ctx.agentId,
          teamScope: ctx.teamScope,
          displayName: userObj.displayName?.trim() || 'Hypertask agent',
          source: 'agent' as const,
        }
      : null
    const suppliedAttachment = Boolean(has_attachments) || Boolean(images?.length) || (Array.isArray(body.attachments) && body.attachments.length > 0)
    if (writingPolicy && ctx.agentId && kind === undefined && suppliedAttachment) {
      return NextResponse.json(buildFieldError('missing_field', 'kind', AGENT_LOG_NO_FILES), { status: 400 })
    }
    const legacyRouting = writingPolicy ? undefined : {
      flagEnabled: true,
      replyToCommentId: reply_to_comment_id,
      replyToInvocationId: reply_to_invocation_id,
      mentionsPerson: textMentionIds.length > 0 ||
        (mentions ?? []).some((mention) => typeof mention.user_id === 'number'),
      hasImages: (images?.length ?? 0) > 0 || /<img\b/i.test(sanitizedText) || hasImageAttachments || has_attachments === true,
    }
    const agentLogEntry: AgentLogEntry | null = routeComment({
      agentId: ctx.agentId,
      kind,
      legacy: legacyRouting,
    }) === 'log' && agentLogPrincipal
      ? await prepareAgentLogEntry(agentLogPrincipal, sanitizedText)
      : null
    if (writingPolicy && ctx.agentId && kind === undefined && !agentLogEntry) {
      return NextResponse.json(
        {
          ...buildFieldError(
            'missing_field',
            'kind',
            'Nothing was saved: this post has no text the agent log can hold. Add text, or choose kind (question|qa|done) to post for people.'
          ),
          ...(dryRun && { valid: false })
        },
        { status: 400 }
      )
    }
    const routedTo = agentLogEntry ? 'log' as const : 'comments' as const
    const logStatusFlagOn = routedTo === 'log'
    const skillContext = await getMcpSkillContext(ctx, task.projectId, [text])

    if (dryRun) {
      return NextResponse.json(
        {
          success: true,
          dry_run: true,
          skill_context: skillContext,
          valid: true,
          would: {
            routedTo,
            ...(kind === undefined ? {} : { kind }),
            task_id: task.id,
            text: sanitizedText,
            content_type: 'html',
            images: images || [],
            mentions: mentions || [],
            ...(reply_to_comment_id === undefined ? {} : { reply_to_comment_id }),
            ...(reply_to_invocation_id === undefined
              ? {}
              : { reply_to_invocation_id })
          }
        },
        { status: 200 }
      )
    }

    const mcpResponse = await withIdempotency(
      'create_comment',
      user.id,
      clientIdempotencyKey,
      idempotencyBody,
      async (): Promise<AddCommentResponse> => {
        if (agentLogEntry) {
          const write = await writeAgentLogEntry({
            principal: agentLogEntry.principal,
            taskId: task.id,
            text: agentLogEntry.text,
            idempotencyKey: clientIdempotencyKey,
          })
          if (write.status === 'written') {
            return {
              success: true,
              routedTo: 'log' as const,
              visibleToPeople: false,
              notice: AGENT_LOG_NOTE,
              url: buildMcpTaskUrl(taskWithOwner.projectId, taskWithOwner.uniqueIndex),
              activity: write.activity,
            }
          }
          if (writingPolicy) {
            const boardMember = await prisma.member.findFirst({
              where: { projectId: taskWithOwner.projectId, agentId: ctx.agentId, status: 'Accepted' },
              select: { id: true },
            })
            if (!boardMember) {
              throw new AgentLogBoardMemberError(
                `This agent is not a member of this board, so nothing was posted. Request access with the hypertask_request_board_access tool (project_id ${taskWithOwner.projectId}); the agent's owner approves it in Inbox → Decisions.`
              )
            }
            throw new AgentLogUnavailableError('Agent log unavailable. Retry later; no comment was published.')
          }
        }

        const comment = await createCommentService({
          kind,
          text: sanitizedText,
          creatorId: user.id,
          taskId: task.id,
          ownerId: taskWithOwner.userId,
          currentUser: userObj,
          agentId: ctx.agentId || undefined,
          teamScope: ctx.teamScope,
          directReplySourceCommentId: ctx.agentId ? reply_to_comment_id : undefined,
          directReplyInvocationId: ctx.agentId ? reply_to_invocation_id : undefined
        })

        void broadcastTaskComment(task.id, { originUserId: user.id })

        const imageUrls =
          images && images.length > 0 ? buildMcpImageUrls(images, task.id) : []

        await persistUrlsForComment(
          sanitizedText,
          task.id,
          comment.id,
          'POST',
          imageUrls,
          { userId: user.id, agentId: ctx.agentId, teamScope: ctx.teamScope }
        )

        const commentWithAttachments = await prisma.comment.findUnique({
          where: { id: comment.id, task: { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) } },
          include: commentInclude(user.id, task.projectId)
        })

        const editorAgents = await loadVisibleReactionAgents(
          comment.editedByAgentId ? [comment.editedByAgentId] : [],
          user.id,
          task.projectId
        )
        const mappedComment = commentWithAttachments
          ? mapCommentToResponse(commentWithAttachments, user.id, task.projectId, false, editorAgents)
          : null
        const attributedComment = mappedComment
          ? applyDurableCommentAttribution(
              mappedComment,
              commentWithAttachments,
              user.id,
              task.projectId
            )
          : null

        const sessionAgent = await getMcpSessionAgentSummary(ctx.agentId, user.id);

        return {
          success: true,
          routedTo: 'comments' as const,
          visibleToPeople: true,
          url: buildMcpTaskUrl(taskWithOwner.projectId, taskWithOwner.uniqueIndex),
          ...(sessionAgent ? { agent: sessionAgent } : {}),
          comment: {
            kind: comment.kind ?? null,
            id: comment.id,
            text: comment.text || sanitizedText,
            createdAt: (comment.createdAt instanceof Date ? comment.createdAt : new Date()).toISOString(),
            editedAt: comment.editedAt?.toISOString() ?? null,
            editedBy: comment.editedByUserId != null
              ? {
                  userId: comment.editedByUserId,
                  agentId: comment.editedByAgentId && editorAgents.has(comment.editedByAgentId) ? comment.editedByAgentId : null,
                  ...(comment.editedByAgentId ? { isAgent: true as const } : {})
                }
              : null,
            creatorId: comment.creatorId || user.id,
            ...(attributedComment?.agent ? { agent: attributedComment.agent } : {}),
            ...(attributedComment?.agent_display_name
              ? { agent_display_name: attributedComment.agent_display_name }
              : {}),
            attachments: attributedComment?.attachments?.map(att => ({
              id: att.id,
              fileName: att.fileName,
              fileType: att.fileType,
              fileSize: String(att.fileSize),
              fileSource: att.fileSource,
            })) || []
          }
        }
      },
      ctx.teamScope != null ? ctx.agentId : undefined,
      ctx.teamScope
    )

    const createdStatus = mcpResponse.routedTo === 'log' && logStatusFlagOn ? 202 : 201

    return NextResponse.json({ ...mcpResponse, skill_context: skillContext }, { status: createdStatus })
  } catch (error) {
    if (error instanceof AgentLogUnavailableError) return NextResponse.json({ success: false, error: error.message }, { status: 503 })
    if (error instanceof AgentLogBoardMemberError) {
      return NextResponse.json({ success: false, error: error.message, code: 'forbidden' }, { status: 403 })
    }
    if (error instanceof AgentWritingError) return NextResponse.json({ success: false, error: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 })
    if (isPlanLimitReachedError(error)) {
      const response = planLimitResponse(error);
      return NextResponse.json(response.body, { status: response.status });
    }
    if (error instanceof IdempotencyAccessError) return NextResponse.json({ error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error)
    if (identifierResponse) return identifierResponse
    if (error instanceof AgentInvocationNotPendingError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 409 }
      )
    }
    if (error instanceof IdempotencyInProgressError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 409 }
      )
    }
    throw error
  }

  })(request)
}
