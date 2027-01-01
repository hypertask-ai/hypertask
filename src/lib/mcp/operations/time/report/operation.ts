import type { AgentId, ProjectId, TaskId, TeamId, UserId } from '@/lib/ids';
import { buildFieldError } from '@/lib/mcp/fieldError';
import { refuseField } from '@/lib/mcp/routeQuery';
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'

import { readQueryParams } from "@/lib/mcp/registry/list-fields";
import { timeOperations } from "@/lib/mcp/registry/time";
import { rejectUnknownQueryParams } from "@/lib/mcp/registry/unknown-query-params";
import { findTaskByStringIdentifier, taskIdentifierErrorResponse } from "@/lib/mcp/tasks/resolveTask";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import prisma from "@/lib/prisma";
import { listReport } from "@/lib/timeTracking";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: "Unauthorized. Invalid or missing authentication token." },
      { status: 401 }
    );
  }

  const { queryKeys, queryAliases } = timeOperations.report;
  const unknownParam = rejectUnknownQueryParams(request.nextUrl.searchParams, queryKeys, request, queryAliases);
  if (unknownParam) return unknownParam;

  const { restRequest } = timeOperations.report;
  const parsedQuery = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams));
  if (!parsedQuery.success) {
    const [{ path, message }] = parsedQuery.error.issues;
    return refuseField(String(path[0]), message, request);
  }
  const query = parsedQuery.data;
  const filterUserId = query.user === "me" ? ctx.user.id : query.user;

  if (query.board !== undefined) {
    const { error } = await validateProjectAccess(query.board as ProjectId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope);
    const archivedBoard = error?.status === 404
      ? await prisma.project.findFirst({
          where: { AND: [{ id: query.board, status: "Archive" }, getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope)] },
          select: { id: true },
        })
      : null;
    if (error && !archivedBoard) {
      return NextResponse.json(buildFieldError("forbidden", "board", "Project not found or access denied"), { status: 403 });
    }
  }

  let taskId: TaskId | undefined;
  if (query.task) {
    let task;
    try {
      task = await findTaskByStringIdentifier(ctx.user, query.task, ctx.agentId as AgentId | null, ctx.teamScope);
    } catch (error) {
      const response = taskIdentifierErrorResponse(error);
      if (response) return response;
      throw error;
    }
    if (!task) {
      return NextResponse.json(
        { success: false, error: "Task not found or access denied" },
        { status: 404 }
      );
    }
    taskId = task.id as TaskId;
  }

  const entries = await listReport(ctx.user.id as UserId, {
    agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope,
    teamId: query.team as TeamId | undefined,
    boardId: query.board,
    taskId,
    filterUserId,
    from: query.from,
    to: query.to,
    runningOnly: query.running,
  });

  return NextResponse.json({
    success: true,
    entries: entries.map((entry) => ({
      ...entry,
      startedAt: entry.startedAt.toISOString(),
      endedAt: entry.endedAt?.toISOString() ?? null,
      pausedAt: entry.pausedAt?.toISOString() ?? null,
    })),
  });

  })(request)
}
