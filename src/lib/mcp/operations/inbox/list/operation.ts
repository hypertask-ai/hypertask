import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { getMcpSessionAgentSummary } from '@/lib/mcp/agents'
import notificationGetAll from '@/utils/controllers/notifications/getAll'
import { getStructuredInboxForAgent } from '@/utils/controllers/notifications/getStructuredInboxForAgent'
import prisma from '@/lib/prisma'
import { getProjectListingWhere } from '@/utils/controllers/projects/getAllIncludes'
import { generalConfig } from '@/lib/configs/general.config'
import { getBlockers } from '@/lib/mcp/operations/inbox/list/blockers'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { filterInboxRows, isFiltered, type InboxFilter } from '@/lib/mcp/operations/inbox/list/filters'
import { keepAllowedSplits, normalizeInboxStructuredHasUnseen } from '@/lib/mcp/operations/inbox/list/structuredInbox'
import { INBOX_ITEM_STATES, inboxAgentInvocationsOperation, inboxListIdsSchema } from '@/lib/mcp/registry/inbox'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { strictBooleanParam } from '@/lib/mcp/registry/list-params'
import { getInboxTabs } from '@/utils/helperFunctions/inboxHelpers'

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
    try {
        const rateLimited = await checkMcpRateLimit(request)
        if (rateLimited) return rateLimited
        const ctx = await validateMcpAuth(request)

        if (!ctx) {
            return createUnauthorizedResponse(
                'Invalid or missing authentication token.'
            )
        }
        const user = ctx.user;
        const invocationsParam = strictBooleanParam('agent_invocations').safeParse(request.nextUrl.searchParams.get('agent_invocations'))
        if (!invocationsParam.success) {
            return NextResponse.json(buildFieldError('invalid_field', 'agent_invocations', invocationsParam.error.issues[0].message, [true, false]), { status: 400 })
        }
        if (request.nextUrl.searchParams.has('waiting_on')) return await getBlockers(request, ctx)

        if (invocationsParam.data) {
            if (!ctx.agentId) {
                return NextResponse.json(
                    { success: false, error: 'agent_invocations requires an agent token' },
                    { status: 403 }
                )
            }
            const { restRequest } = inboxAgentInvocationsOperation
            const parsed = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams))
            if (!parsed.success) {
                return NextResponse.json(
                    { success: false, error: 'project_id and task_id must be positive integers' },
                    { status: 400 }
                )
            }
            const { project_id: projectId, task_id: taskId } = parsed.data

            const agentInvocations = await prisma.notification.findMany({
                where: {
                    agentId: ctx.agentId,
                    projectId,
                    taskId,
                    type: 'Mentioned',
                    status: 'Normal',
                    agentReplyConsumedAt: null,
                    fromAgentId: null,
                    fromUserId: { not: generalConfig.hyperAiId },
                    task: {
                        status: 'Normal',
                        project: getProjectListingWhere(user.id, ctx.agentId, ctx.teamScope),
                    },
                },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: 100,
                select: {
                    id: true,
                    taskId: true,
                    projectId: true,
                    commentId: true,
                    fromUserId: true,
                    createdAt: true,
                },
            })

            return NextResponse.json({
                success: true,
                agent_invocations: agentInvocations.map((invocation) => ({
                    id: invocation.id,
                    task_id: invocation.taskId,
                    project_id: invocation.projectId,
                    comment_id: invocation.commentId,
                    from_user_id: invocation.fromUserId,
                    created_at: invocation.createdAt.toISOString(),
                })),
            })
        }

        const listIds = inboxListIdsSchema.safeParse(readQueryParams(inboxListIdsSchema, request.nextUrl.searchParams))
        if (!listIds.success) {
            const [issue] = listIds.error.issues
            const field = String(issue.path[0])
            return NextResponse.json(buildFieldError('invalid_field', field, issue.message, field === 'state' ? INBOX_ITEM_STATES : undefined), { status: 400 })
        }
        const { project: _project, projectId: _projectId, ...rowFilter } = listIds.data
        const filter: InboxFilter = {
            ...rowFilter,
            projectIds: ['project_id', 'projectId', 'project'].flatMap((name) => request.nextUrl.searchParams.getAll(name)).map(Number),
        }
        const filtered = isFiltered(filter)

        if (ctx.agentId) {
            const [userInboxResult, agentInbox] = await Promise.all([
                notificationGetAll(user.id.toString(), { withCachedDescription: false }, ctx.agentId, ctx.teamScope),
                getStructuredInboxForAgent({
                    userId: user.id,
                    agentId: ctx.agentId, teamScope: ctx.teamScope,
                    scopeToAgentBoards: true,
                }),
            ])

            if (!agentInbox.ok) {
                if (agentInbox.kind === 'not_found') {
                    return NextResponse.json(
                        { success: false, error: 'Agent does not exist' },
                        { status: 404 }
                    )
                }
                return NextResponse.json(
                    { success: false, error: 'Failed to load inbox' },
                    { status: 500 }
                )
            }

            const { status, json } = userInboxResult
            if (status !== 200 || !json || !('structuredData' in json)) {
                return NextResponse.json(
                    { success: false, error: 'Failed to load inbox' },
                    { status: 500 }
                )
            }

            const savedSplits = 'splitsNoImportant' in json ? json.splitsNoImportant : []
            const splitsNoImportant = await keepAllowedSplits(savedSplits, ctx)
            const hidesSplits = splitsNoImportant.length < savedSplits.length
            const showImportantSplit = 'showImportantSplit' in json ? json.showImportantSplit : false
            const userRows = filterInboxRows(json.notifications, filter)
            const agentRows = filterInboxRows(agentInbox.notifications, filter)
            for (const notification of [...userRows, ...agentRows]) recordAgentBoardScopeMiss(notification.projectId, "read");
            return NextResponse.json({
                success: true,
                user_structured_data: normalizeInboxStructuredHasUnseen(filtered || hidesSplits ? getInboxTabs(userRows, splitsNoImportant, showImportantSplit) : json.structuredData, userRows),
                user_notifications: userRows,
                agent_structured_data: normalizeInboxStructuredHasUnseen(filtered ? getInboxTabs(agentRows) : agentInbox.structuredData, agentRows),
                agent_notifications: agentRows,
                user_splits_no_important: splitsNoImportant,
                user_show_important_split: showImportantSplit,
            })
        }

        const { status, json } = await notificationGetAll(user.id.toString(), { withCachedDescription: false }, ctx.agentId, ctx.teamScope)

        if (status !== 200 || !json || !('structuredData' in json)) {
            return NextResponse.json(
                { success: false, error: 'Failed to load inbox' },
                { status: 500 }
            )
        }

        const rows = filterInboxRows(json.notifications, filter)
        const splitsNoImportant = 'splitsNoImportant' in json ? json.splitsNoImportant : []
        const showImportantSplit = 'showImportantSplit' in json ? json.showImportantSplit : false

        return NextResponse.json({
            success: true,
            structuredData: normalizeInboxStructuredHasUnseen(filtered ? getInboxTabs(rows, splitsNoImportant, showImportantSplit) : json.structuredData, rows),
            user_notifications: rows,
            splitsNoImportant,
            showImportantSplit,
        })
    } catch (error) {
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
