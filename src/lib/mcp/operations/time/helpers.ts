import type { AgentId, TaskId, UserId } from "@/lib/ids";
import { validateMcpAuth, checkMcpRateLimit } from "@/lib/mcp/auth";
import type { McpAuthContext } from "@/lib/mcp/auth/types";
import { parseInt32IdOrNaN } from "@/lib/mcp/parseInt32Id";
import { refuseUnknownFields } from "@/lib/mcp/registry/task-write-body";
import { timeTaskRestRequestSchema } from "@/lib/mcp/registry/time";
import { findTaskByStringIdentifier, taskIdentifierErrorResponse } from "@/lib/mcp/tasks/resolveTask";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";

type McpTimeContext = McpAuthContext & { user: { id: UserId }; agentId: AgentId | null };
type McpTimeTask = NonNullable<Awaited<ReturnType<typeof findTaskByStringIdentifier>>> & { id: TaskId };

export async function authenticateMcpTime(request: NextRequest) {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) {
    return { ctx: null, body: null, response: rateLimited };
  }
  const ctx = await validateMcpAuth(request) as McpTimeContext | null;
  if (!ctx) {
    return {
      ctx: null,
      body: null,
      response: NextResponse.json(
        { success: false, error: "Unauthorized. Invalid or missing authentication token." },
        { status: 401 }
      ),
    };
  }

  const body = await request.json().catch((error: unknown) => {
    console.warn("[mcp/time] Could not parse the request", error instanceof Error ? error.name : "unknown");
    return null;
  });
  return { ctx, body, response: null };
}

export function readEntryId(body: any) {
  const entryId = parseInt32IdOrNaN(body?.entry_id);
  if (!Number.isInteger(entryId)) {
    return {
      entryId: null,
      response: NextResponse.json(
        { success: false, error: "entry_id must be a positive integer" },
        { status: 400 }
      ),
    };
  }
  return { entryId, response: null };
}

export async function resolveMcpTimeTask(
  request: NextRequest,
  options: { allowArchived?: boolean; acceptedFields?: readonly string[] } = {}
) {
  const { ctx, body, response } = await authenticateMcpTime(request);
  if (response) {
    return { ctx, task: null, body, response };
  }

  const unknownField = options.acceptedFields ? refuseUnknownFields(body, options.acceptedFields) : null;
  if (unknownField) return { ctx, task: null, body, response: unknownField };

  const parsed = timeTaskRestRequestSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ctx,
      task: null,
      body,
      response: NextResponse.json(
        { success: false, error: "task must be a task ID, unique index, or ticket ID" },
        { status: 400 }
      ),
    };
  }

  let task;
  try {
    task = await findTaskByStringIdentifier(ctx.user, parsed.data.task, ctx.agentId, ctx.teamScope) as McpTimeTask | null;
  } catch (error) {
    const response = taskIdentifierErrorResponse(error);
    if (response) return { ctx, task: null, body, response };
    throw error;
  }
  const activeProject = task
    ? await prisma.project.findFirst({
        where: {
          id: task.projectId,
          status: options.allowArchived
            ? { in: ["Normal", "Archive"] }
            : "Normal",
          ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
        },
        select: { id: true },
      })
    : null;
  if (!task || !activeProject) {
    return {
      ctx,
      task: null,
      body,
      response: NextResponse.json(
        { success: false, error: "Task not found or access denied" },
        { status: 404 }
      ),
    };
  }

  return { ctx, task, body, response: null };
}
