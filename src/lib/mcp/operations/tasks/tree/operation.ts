import type { AgentId, TaskId, UserId } from '@/lib/ids';
import { ApiError } from '@/lib/mcp-server/utils/errors';
import { refusalOf, refusalResponse } from '@/lib/api/refusal';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { parseInt32Id } from "@/lib/mcp/parseInt32Id";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { findTaskByIdentifier, taskIdentifierErrorResponse } from "@/lib/mcp/tasks/resolveTask";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export interface TaskTreeNode {
  id: number;
  ticketNumber?: string;
  title: string;
  uniqueIndex?: number;
  children?: TaskTreeNode[];
}

export interface TaskTreeResponse {
  success: boolean;
  tree: TaskTreeNode;
}

const MAX_ANCESTOR_HOPS = 256;

type TreeTaskRow = {
  id: number;
  ticketNumber: string | null;
  title: string;
  uniqueIndex: number | null;
};


function parseTreeQuery(searchParams: URLSearchParams):
  | {
      ok: true;
      task_id?: number;
      ticket_number?: string;
      depth?: number;
    }
  | { ok: false; error: string } {
  const rawTaskId = searchParams.get("task_id");
  const rawTicket = searchParams.get("ticket_number");
  const rawDepth = searchParams.get("depth");

  const hasTaskId = rawTaskId !== null && rawTaskId !== "";
  const hasTicket = rawTicket !== null && rawTicket.trim().length > 0;

  if (hasTaskId && hasTicket) {
    return {
      ok: false,
      error: "Provide exactly one of task_id or ticket_number, not both",
    };
  }
  if (!hasTaskId && !hasTicket) {
    return {
      ok: false,
      error: "Provide exactly one of task_id or ticket_number",
    };
  }

  let task_id: number | undefined;
  if (hasTaskId) {
    const n = parseInt32Id(rawTaskId!.trim());
    if (n === null) {
      return { ok: false, error: "task_id must be a positive integer" };
    }
    task_id = n;
  }

  let ticket_number: string | undefined;
  if (hasTicket) {
    const t = rawTicket!.trim();
    if (t.length < 1) {
      return { ok: false, error: "ticket_number must be a non-empty string" };
    }
    ticket_number = t;
  }

  let depth: number | undefined;
  if (rawDepth !== null && rawDepth !== "") {
    const d = parseInt(rawDepth.trim(), 10);
    if (Number.isNaN(d) || d < 0) {
      return { ok: false, error: "depth must be a non-negative integer" };
    }
    depth = d;
  }

  return { ok: true, task_id, ticket_number, depth };
}

async function findRootTaskId(
  anchorTaskId: TaskId,
  userId: UserId,
  agentId?: AgentId | null,
  teamScope?: AgentTokenTeamScope | null,
): Promise<{ rootId: TaskId; rootTask?: TreeTaskRow } | { error: string }> {
  const visited = new Set<number>();
  let currentId = anchorTaskId;

  for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop++) {
    if (visited.has(currentId)) {
      return { error: "Invalid parent chain (cycle detected)" };
    }
    visited.add(currentId);

    const task = await prisma.task.findFirst({
      where: {
        id: currentId,
        project: getProjectWhere(userId, agentId, teamScope),
      },
      select: { id: true, parentTaskId: true, ticketNumber: true, title: true, uniqueIndex: true },
    });

    if (!task) {
      return { error: "Task not found or access denied" };
    }

    if (task.parentTaskId == null) {
      return {
        rootId: task.id as TaskId,
        rootTask: typeof task.title === "string" ? task : undefined,
      };
    }

    currentId = task.parentTaskId as TaskId;
  }

  return { error: "Parent chain exceeds maximum depth" };
}

async function buildTreeNode(
  taskId: TaskId,
  userId: UserId,
  remainingDepth: number | undefined,
  agentId?: AgentId | null,
  teamScope?: AgentTokenTeamScope | null,
  preloaded?: TreeTaskRow,
): Promise<TaskTreeNode> {
  const task = preloaded ?? (await prisma.task.findFirst({
    where: {
      id: taskId,
      project: getProjectWhere(userId, agentId, teamScope),
    },
    select: {
      id: true,
      ticketNumber: true,
      title: true,
      uniqueIndex: true,
    },
  }));

  if (!task) {
    throw new ApiError("Task not found in tree build", 500);
  }

  const node: TaskTreeNode = {
    id: task.id,
    title: task.title,
  };
  if (task.ticketNumber) {
    node.ticketNumber = task.ticketNumber;
  }
  if (task.uniqueIndex !== undefined && task.uniqueIndex !== null) {
    node.uniqueIndex = task.uniqueIndex;
  }

  if (remainingDepth === 0) {
    return node;
  }

  const childrenRows = await prisma.task.findMany({
    where: {
      parentTaskId: taskId,
      status: { not: "Deleted" },
      project: getProjectWhere(userId, agentId, teamScope),
    },
    select: { id: true, ticketNumber: true, title: true, uniqueIndex: true },
    orderBy: { uniqueIndex: "asc" },
  });

  if (childrenRows.length === 0) {
    return { ...node, children: [] };
  }

  const nextDepth =
    remainingDepth === undefined ? undefined : remainingDepth - 1;
  const children = await Promise.all(
    childrenRows.map((row) => buildTreeNode(row.id as TaskId, userId, nextDepth, agentId, teamScope, row))
  );

  return { ...node, children };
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
    const parsed = parseTreeQuery(request.nextUrl.searchParams);
    if (!parsed.ok) {
      return NextResponse.json(
        { success: false, error: parsed.error },
        { status: 400 }
      );
    }

    const anchor = await findTaskByIdentifier(
      user,
      {
        task_id: parsed.task_id ?? null,
        ticket_number: parsed.ticket_number ?? null,
        unique_index: null,
        project_id: null,
      },
      ctx.agentId, undefined, ctx.teamScope
    );

    if (!anchor) {
      return NextResponse.json(
        { success: false, error: "Task not found or access denied" },
        { status: 404 }
      );
    }

    const rootResult = await findRootTaskId(anchor.id as TaskId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope);
    if ("error" in rootResult) {
      const status =
        rootResult.error.includes("cycle") ||
        rootResult.error.includes("maximum")
          ? 400
          : 404;
      return NextResponse.json(
        { success: false, error: rootResult.error },
        { status }
      );
    }

    const tree = await buildTreeNode(
      rootResult.rootId,
      user.id as UserId,
      parsed.depth,
      ctx.agentId as AgentId | null, ctx.teamScope,
      rootResult.rootTask
    );

    const body: TaskTreeResponse = {
      success: true,
      tree,
    };
    return NextResponse.json(body);
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return refusalResponse(refusal);
    const identifierResponse = taskIdentifierErrorResponse(error);
    if (identifierResponse) return identifierResponse;
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
      },
      { status: 500 }
    );
  }

  })(request)
}
