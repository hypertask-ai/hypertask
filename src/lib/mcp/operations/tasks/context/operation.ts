import type { ProjectId, UserId } from '@/lib/ids';
import { getMcpSkillContext } from '@/lib/mcp/skills/context';
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport';
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';

import prisma from '@/lib/prisma';
import { loadTaskAgentActivities, mapRelatedTaskContext, relatedTaskContextSelect } from '@/lib/mcp/tasks/relatedTaskContext';
import { extractPrLinks } from '@/lib/mcp/tasks/extractPrLinks';
import {
  derivePullRequestDisplayState,
  parseGithubPullRequestUrl,
  type PullRequestCheckState,
  type PullRequestLifecycle,
} from '@/lib/pullRequests/githubPullRequests';
import { refreshTaskPullRequests } from '@/lib/pullRequests/taskPullRequests';
import {
  mapTaskToMcpGetResponse,
  taskMcpGetInclude,
} from '@/lib/mcp/tasks/mappers';
import { findReusedKeyCollisions, findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import { nameMovedTicketKeys } from '@/lib/mcp/tasks/previousTicketNumbers';
import { mapVisibleMcpAgent, mcpVisibleAgentSelect } from '@/lib/mcp/agents';
import { resolvePublicAgentDisplayName } from '@/lib/agents/publicAgent';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';

const FULL_COMMENT_LIMIT = 20;
const SUMMARY_COMMENT_LIMIT = 3;
const PR_LINK_SCAN_LIMIT = 200;

function validationError(message: string) {
  return NextResponse.json(
    { success: false, error: message },
    { status: 400 }
  );
}

function parseRequiredPositiveInteger(
  searchParams: URLSearchParams,
  name: string
): { ok: true; value: number } | { ok: false; response: NextResponse } {
  const raw = searchParams.get(name);
  if (raw === null) {
    return { ok: false, response: validationError(`${name} is required`) };
  }

  if (!/^\d+$/.test(raw.trim())) {
    return {
      ok: false,
      response: validationError(`${name} must be a positive integer`),
    };
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return {
      ok: false,
      response: validationError(`${name} must be a positive integer`),
    };
  }

  return { ok: true, value };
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
          error: 'Unauthorized. Invalid or missing authentication token.',
        },
        { status: 401 }
      );
    }

    const searchParams = request.nextUrl.searchParams;
    const rawTicketNumber = searchParams.get('ticket_number')?.trim() || null;
    const hasUniqueIndex = searchParams.get('unique_index') !== null && searchParams.get('task_id') === null;
    const idResult = rawTicketNumber ? null : parseRequiredPositiveInteger(searchParams, hasUniqueIndex ? 'unique_index' : 'task_id');
    if (idResult && !idResult.ok) return idResult.response;
    const projectIdResult = !rawTicketNumber || searchParams.get('project_id') !== null ? parseRequiredPositiveInteger(searchParams, 'project_id') : null;
    if (projectIdResult && !projectIdResult.ok) return projectIdResult.response;

    const summaryParam = searchParams.get('summary');
    if (
      summaryParam !== null &&
      summaryParam !== 'true' &&
      summaryParam !== 'false'
    ) {
      return validationError("summary must be either 'true' or 'false'");
    }

    const taskId = !rawTicketNumber && !hasUniqueIndex ? idResult!.value : null;
    const uniqueIndex = !rawTicketNumber && hasUniqueIndex ? idResult!.value : null;
    const requestedProjectId = projectIdResult ? projectIdResult.value : null;
    const summary = summaryParam === 'true';

    const resolvedTask = await findTaskByIdentifier(
      ctx.user,
      { task_id: taskId, ticket_number: rawTicketNumber, unique_index: uniqueIndex, project_id: taskId != null ? null : requestedProjectId },
      ctx.agentId, undefined, ctx.teamScope
    );
    const movedFromOldProject = resolvedTask && taskId != null && requestedProjectId != null && resolvedTask.projectId !== requestedProjectId && prisma.taskNumberAlias?.findFirst ? await prisma.taskNumberAlias.findFirst({ where: { taskId: resolvedTask.id, projectId: requestedProjectId }, select: { id: true } }) : null;
    if (!resolvedTask || (taskId != null && requestedProjectId != null && resolvedTask.projectId !== requestedProjectId && !movedFromOldProject)) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      );
    }
    const projectId = resolvedTask.projectId;

    const commentWhere = {
      taskId: resolvedTask.id,
      activity: { equals: Prisma.DbNull },
    } satisfies Prisma.CommentWhereInput;
    const relatedTaskAccess = {
      status: { not: 'Deleted' },
      project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
    } satisfies Prisma.TaskWhereInput;
    const relatedTaskSelect = relatedTaskContextSelect(ctx.user.id as UserId);
    const commentLimit = summary
      ? SUMMARY_COMMENT_LIMIT
      : FULL_COMMENT_LIMIT;

    const [task, commentCount, recentComments, prComments, relations] =
      await Promise.all([
        prisma.task.findFirst({
          where: {
            id: resolvedTask.id,
            project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
            projectId,
            status: { not: 'Deleted' },
          },
          include: {
            ...taskMcpGetInclude(ctx.user.id, ctx.agentId, ctx.teamScope),
            pullRequests: {
              orderBy: { createdAt: 'asc' },
              select: {
                id: true,
                repositoryOwner: true,
                repositoryName: true,
                number: true,
                url: true,
                title: true,
                lifecycle: true,
                checkState: true,
                headSha: true,
                updatedAt: true,
              },
            },
            savedContent: {
              where: { userId: ctx.agentId ? -1 : ctx.user.id, commentId: null, type: 'Private' },
              select: { id: true, type: true },
            },
          },
          omit: { descriptionJson: true },
          relationLoadStrategy: 'join',
        }),
        prisma.comment.count({
          where: {
            ...commentWhere,
            task: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
          },
        }),
        prisma.comment.findMany({
          where: {
            ...commentWhere,
            task: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
          },
          select: {
            id: true,
            text: true,
            createdAt: true,
            agentDisplayName: true,
            agent: {
              select: mcpVisibleAgentSelect(ctx.user.id, projectId),
            },
            creator: {
              select: {
                email: true,
                displayName: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: commentLimit,
          relationLoadStrategy: 'join',
        }),
        prisma.comment.findMany({
          where: {
            ...commentWhere,
            task: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
          },
          select: {
            text: true,
            commentText: true,
          },
          orderBy: { createdAt: 'asc' },
          take: PR_LINK_SCAN_LIMIT,
        }),
        prisma.taskRelations.findMany({
          where: {
            OR: [
              {
                sourceTaskId: resolvedTask.id,
                targetTask: relatedTaskAccess,
              },
              {
                targetTaskId: resolvedTask.id,
                sourceTask: relatedTaskAccess,
              },
            ],
          },
          select: {
            sourceTaskId: true,
            targetTaskId: true,
            relationType: true,
            sourceTask: { select: relatedTaskSelect },
            targetTask: { select: relatedTaskSelect },
          },
          orderBy: { createdAt: 'asc' },
          relationLoadStrategy: 'join',
        }),
      ]);

    if (!task) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      );
    }

    const baseMappedTask = mapTaskToMcpGetResponse(task, ctx.user.id, ctx.agentId, ctx.teamScope);
    const comments = recentComments.reverse().map((comment) => {
      const agent = mapVisibleMcpAgent(comment.agent, ctx.user.id, projectId);
      const agentDisplayName = resolvePublicAgentDisplayName({
        hasAgentRow: Boolean(comment.agent),
        visibleAgent: agent,
        storedDisplayName: comment.agentDisplayName,
      });
      return {
        id: comment.id,
        author:
          agentDisplayName ||
          comment.creator?.displayName ||
          comment.creator?.email ||
          'Unknown',
        text: comment.text,
        createdAt: comment.createdAt.toISOString(),
      };
    });
    const [[mappedTask], relatedTasks, refreshedPullRequests, agentActivities, reusedKeyCollisions, skillContext] = await Promise.all([
      nameMovedTicketKeys(ctx.user.id as UserId, [baseMappedTask]),
      Promise.all(relations.map(async (relation) => {
        const outgoing = relation.sourceTaskId === resolvedTask.id;
        const relatedTask = outgoing
          ? relation.targetTask
          : relation.sourceTask;

        return {
          ...await mapRelatedTaskContext(relatedTask, ctx.user.id as UserId, relatedTaskAccess),
          relationType: relation.relationType,
          direction: outgoing ? 'outgoing' : 'incoming',
        };
      })),
      refreshTaskPullRequests(task.id, task.pullRequests, { projectId, userId: ctx.user.id }),
      loadTaskAgentActivities(
        { id: resolvedTask.id, projectId } as { id: number; projectId: ProjectId },
        ctx.user.id as UserId,
        relatedTaskAccess,
        true,
      ),
      typeof findReusedKeyCollisions === 'function' && (rawTicketNumber || uniqueIndex != null) ? findReusedKeyCollisions(ctx.user, [task], { ticketNumbers: rawTicketNumber ? [rawTicketNumber] : undefined, uniqueIndex, projectId: requestedProjectId }, ctx.agentId, undefined, ctx.teamScope) : Promise.resolve([]),
      getMcpSkillContext(ctx, projectId, [baseMappedTask.title, baseMappedTask.description, ...comments.map(comment => comment.text)]),
    ]);
    const pullRequests = refreshedPullRequests.map((pullRequest) => {
      const lifecycle = pullRequest.lifecycle as PullRequestLifecycle;
      const checkState = pullRequest.checkState as PullRequestCheckState;
      return {
        id: pullRequest.id,
        repositoryOwner: pullRequest.repositoryOwner,
        repositoryName: pullRequest.repositoryName,
        number: pullRequest.number,
        url: pullRequest.url,
        title: pullRequest.title,
        lifecycle,
        checkState,
        headSha: pullRequest.headSha,
        updatedAt: pullRequest.updatedAt,
        displayState: derivePullRequestDisplayState(lifecycle, checkState),
      };
    });
    const legacyPullRequestUrls = extractPrLinks(
      mappedTask.description,
      ...prComments.flatMap((comment) => [comment.text, comment.commentText])
    )
      .map((url) => parseGithubPullRequestUrl(url)?.url)
      .filter((url): url is string => Boolean(url));
    const linkedPRs = [
      ...new Set([
        ...pullRequests.map((pullRequest) => pullRequest.url),
        ...legacyPullRequestUrls,
      ]),
    ];
    return NextResponse.json({
      success: true,
      ...(reusedKeyCollisions.length ? { reusedKeyCollisions } : {}),
      task: {
        id: mappedTask.id,
        ticketNumber: mappedTask.ticketNumber,
        ...(mappedTask.previousTicketNumbers ? { previousTicketNumbers: mappedTask.previousTicketNumbers } : {}),
        title: mappedTask.title,
        description: mappedTask.description,
        section: mappedTask.section,
        labels: mappedTask.labels,
        assignees: mappedTask.assignees,
        priority: mappedTask.priority,
        dueDate: mappedTask.dueDate,
        savedContent: mappedTask.savedContent,
      },
      skill_context: skillContext,
      parent: mappedTask.parent_task ?? null,
      subtasks: mappedTask.sub_tasks,
      relatedTasks,
      comments,
      ...(agentActivities ? { agentActivities } : {}),
      pullRequests,
      linkedPRs,
      linkedPRsTruncated: commentCount > PR_LINK_SCAN_LIMIT,
      commentCount,
      truncated: commentCount > commentLimit,
    });
  } catch (error) {
    const identifierResponse = taskIdentifierErrorResponse(error);
    if (identifierResponse) return identifierResponse;
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }

  })(request)
}
