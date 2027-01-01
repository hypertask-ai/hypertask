import type { AgentId, UserId as LeaseUserId, ProjectId, TaskId } from "@/lib/ids";
import { agentIdSchema, userIdSchema, type UserId } from "@/lib/identity";
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { taskIdentifierErrorResponse } from "@/lib/mcp/tasks/resolveTask";
import { findIdParamOutOfRange, idOutOfRangeMessage } from "@/lib/mcp/listParams";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, withMcpRouteMutationLease as withAdoptedAgentMutationLease } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import {
  getMcpSessionAgentSummary,
  mcpVisibleAgentSelect,
} from "@/lib/mcp/agents";
import { mapTaskAssignee } from "@/lib/mcp/tasks/mappers";
import type { McpTaskAssignee } from "@/lib/mcp/tasks/types";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import assigneesAssign from "@/utils/controllers/assignees/assign";
import getMemberAndOwner from "@/utils/controllers/getMemberAndOwnerForBoard";
import { IUser } from "@/models/model";
import { broadcastBoardChange, broadcastTaskChange } from "@/lib/realtime/server";
import { assigneeLookupStatusFilter } from "@/lib/mcp/tasks/activeTaskMutation";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import { isAgentOnBoard } from "@/utils/controllers/agents/boardMembers";
import { readTaskWriteBody } from "@/lib/mcp/registry/task-write-body";


export type McpAssigneeResponseItem = McpTaskAssignee & {
  userId: UserId;
};

interface AssignBody {
  task_id?: number;
  ticket_number?: string;
  project_id?: number;
  unique_index?: number;
  user_id?: number;
  user_ids?: number[];
  mode?: "multiple";
  assign_self?: boolean;
  agent_id?: string;
  intent?: "assign" | "unassign";
}

const ACCEPTED_FIELDS: readonly (keyof AssignBody)[] = [
  "task_id", "ticket_number", "project_id", "unique_index", "user_id", "user_ids", "mode", "assign_self", "agent_id", "intent",
];

interface AssignmentResult {
  assignStatus: "Assigned" | "Unassigned" | "Conflict";
  assignmentOutcome?: "created" | "already-assigned" | "stale-task";
}

async function findTaskByIdentifier(
  user: { id: number },
  agentId: AgentId | null | undefined,
  options: {
    task_id?: number | null;
    ticket_number?: string | null;
    unique_index?: number | null;
    project_id?: number | null;
    allowNonNormalStatus?: boolean;
  },
  teamScope?: AgentTokenTeamScope | null,
) {
  const { task_id, ticket_number, unique_index, project_id, allowNonNormalStatus } =
    options;

  const orConditions: any[] = [];

  if (task_id && !isNaN(Number(task_id))) {
    orConditions.push({ id: task_id });
  }

  if (ticket_number && typeof ticket_number === "string" && ticket_number.length > 0) {
    const ticketCondition: any = { ticketNumber: ticket_number };
    if (project_id) {
      ticketCondition.projectId = project_id;
    }
    orConditions.push(ticketCondition);
  }

  if (
    unique_index != null &&
    unique_index !== undefined &&
    project_id != null &&
    project_id !== undefined
  ) {
    orConditions.push({
      projectId: project_id,
      uniqueIndex: unique_index,
    });
  }

  if (orConditions.length === 0) return null;

  const statusFilter = assigneeLookupStatusFilter(
    allowNonNormalStatus ? "unassign" : "assign"
  );
  const tasks = await prisma.task.findMany({
    where: {
      OR: orConditions,
      ...(statusFilter ? { status: statusFilter } : {}),
      project: getProjectWhere(user.id, agentId, teamScope),
    },
    select: { id: true, projectId: true },
    take: 1,
  });

  return tasks[0] ?? null;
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
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;
    const user = ctx.user;

    let body: AssignBody;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid request body",
        },
        { status: 400 }
      );
    }

    const read = readTaskWriteBody(body, ACCEPTED_FIELDS, {});
    if (!read.ok) return NextResponse.json(read.refused, { status: 400 });

    const { task_id, ticket_number, project_id, unique_index, user_id, user_ids, mode, intent, assign_self, agent_id } =
      body;
    const outOfRange = findIdParamOutOfRange({ task_id, project_id, unique_index, user_id, user_ids });
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: "invalid_field" },
        { status: 400 }
      );
    }

    const assignIntent = intent ?? "assign";
    if (assignIntent !== "assign" && assignIntent !== "unassign") {
      return NextResponse.json(
        { success: false, error: 'intent must be "assign" or "unassign"' },
        { status: 400 }
      );
    }

    const taskIdCount = [!!task_id, !!ticket_number, !!unique_index].filter(Boolean).length;
    if (taskIdCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Either task_id, ticket_number, or (project_id + unique_index) must be provided",
        },
        { status: 400 }
      );
    }
    if (taskIdCount > 1) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Cannot provide multiple task identification methods. Use one of: task_id, ticket_number, or (project_id + unique_index)",
        },
        { status: 400 }
      );
    }
    if (unique_index != null && !project_id) {
      return NextResponse.json(
        {
          success: false,
          error: "project_id is required when using unique_index",
        },
        { status: 400 }
      );
    }

    const hasSingleUser = user_id != null && !isNaN(Number(user_id));
    const hasMultipleUsers = Array.isArray(user_ids) && user_ids.length > 0 && mode === "multiple";

    const hasAgentId = typeof agent_id === "string" && agent_id.trim().length > 0;

    if (!assign_self && !hasAgentId && !hasSingleUser && !hasMultipleUsers) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Either user_id, (user_ids + mode: 'multiple'), agent_id, or assign_self must be provided. For multiple users, mode must be 'multiple'.",
        },
        { status: 400 }
      );
    }
    if (hasSingleUser && hasMultipleUsers) {
      return NextResponse.json(
        {
          success: false,
          error: "Provide either user_id or user_ids, not both",
        },
        { status: 400 }
      );
    }
    if (user_ids && user_ids.length > 0 && mode !== "multiple") {
      return NextResponse.json(
        {
          success: false,
          error: "mode: 'multiple' is required when using user_ids",
        },
        { status: 400 }
      );
    }

    const targetAgentId = !assign_self && hasAgentId ? agentIdSchema.parse(agent_id) : null;
    const isRemoval = assignIntent === "unassign";
    const [taskRead, userRead, visibleAgentRead] = await Promise.allSettled([
      (async () => findTaskByIdentifier(user, ctx.agentId, {
        task_id: task_id ?? null,
        ticket_number: ticket_number ?? null,
        unique_index: unique_index ?? null,
        project_id: project_id ?? null,
        allowNonNormalStatus: assignIntent === "unassign",
      }, ctx.teamScope))(),
      (async () => prisma.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          email: true,
          displayName: true,
          photoURL: true,
        },
      }))(),
      (async () => targetAgentId
        ? prisma.agent.findFirst({
            where: {
              id: targetAgentId,
              ...(isRemoval ? {} : { revokedAt: null }),
              ...boardAgentVisibilityWhere(ctx.user.id as LeaseUserId),
            },
            select: { id: true },
          })
        : null)(),
    ]);

    const task = settledValue(taskRead);
    if (!task) {
      return NextResponse.json(
        {
          success: false,
          error: "Task not found or access denied",
        },
        { status: 404 }
      );
    }

    const userObj = settledValue(userRead);
    if (!userObj) {
      return NextResponse.json(
        {
          success: false,
          error: "User not found",
        },
        { status: 404 }
      );
    }

    const currentUser: IUser = {
      id: userObj.id,
      email: userObj.email ?? "",
      displayName: userObj.displayName ?? undefined,
      photoURL: userObj.photoURL ?? undefined,
      uid: "",
      stripe_customer_id: "",
      joinedAt: new Date(),
      UserSettingId: "",
      UserSetting: {} as IUser["UserSetting"],
    };

    let lastAssignStatus = "Assigned";
    let assignmentOutcome: "created" | "already-assigned" =
      "already-assigned";
    const recordAssignmentResult = (result: AssignmentResult) => {
      lastAssignStatus = result.assignStatus;
      if (result.assignmentOutcome === "created") {
        assignmentOutcome = "created";
      }
    };

    if (assign_self) {
      if (!ctx.agentId) {
        return NextResponse.json(
          { success: false, error: "assign_self requires an agent token" },
          { status: 400 }
        );
      }
      const response = await withAdoptedAgentMutationLease(
        prisma,
        { agentId: ctx.agentId as AgentId | null, userId: currentUser.id as LeaseUserId },
        () =>
          assigneesAssign(
            currentUser,
            userIdSchema.parse(currentUser.id),
            task.id,
            ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId),
            ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId),
            { intent: assignIntent, teamScope: ctx.teamScope }
          )
      );
      if (response.status !== 200) {
        return NextResponse.json(
          {
            success: false,
            error: (response.json as { message?: string }).message ?? "Assign/unassign failed",
          },
          { status: response.status }
        );
      }
      recordAssignmentResult(response.json as AssignmentResult);
    } else if (targetAgentId) {
      const visibleAgent = settledValue(visibleAgentRead);
      const onBoard = await isAgentOnBoard(task.projectId, targetAgentId);
      if (!visibleAgent || (!onBoard && !isRemoval)) {
        return NextResponse.json(
          {
            success: false,
            error:
              visibleAgent && !onBoard
                ? "Agent is not a member of this board. Add the agent to the board before assigning."
                : "Agent not found or not visible to you on this board",
          },
          { status: visibleAgent && !onBoard ? 400 : 404 }
        );
      }
      const response = await withAdoptedAgentMutationLease(
        prisma,
        { agentId: ctx.agentId as AgentId | null, userId: currentUser.id as LeaseUserId },
        () =>
          assigneesAssign(
            currentUser,
            userIdSchema.parse(currentUser.id),
            task.id,
            targetAgentId,
            ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId),
            { intent: assignIntent, teamScope: ctx.teamScope }
          )
      );
      if (response.status !== 200) {
        return NextResponse.json(
          {
            success: false,
            error: (response.json as { message?: string }).message ?? "Assign/unassign failed",
          },
          { status: response.status }
        );
      }
      recordAssignmentResult(response.json as AssignmentResult);
    } else {
      const userIdsToProcess = hasMultipleUsers
        ? (user_ids as number[]).filter((id) => id != null && !isNaN(Number(id)))
        : [user_id as number];

      if (userIdsToProcess.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: "No valid user_id(s) provided",
          },
          { status: 400 }
        );
      }

      const allowedMemberIds =
        assignIntent === "unassign" ? [] : await getMemberAndOwner(task.projectId);
      if (typeof allowedMemberIds === "string") {
        return NextResponse.json(
          {
            success: false,
            error: "Could not resolve project members",
          },
          { status: 500 }
        );
      }
      const allowedSet = new Set(allowedMemberIds);
      const invalidUserIds =
        assignIntent === "unassign"
          ? []
          : userIdsToProcess.filter((uid) => !allowedSet.has(uid));
      if (invalidUserIds.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: `User(s) ${invalidUserIds.join(", ")} are not members of this project. Only project owner and members can be assigned.`,
            details: { field: "user_id", code: "not_project_member", invalidIds: invalidUserIds },
          },
          { status: 400 }
        );
      }

      for (const uid of userIdsToProcess) {
        const response = await withAdoptedAgentMutationLease(
          prisma,
          { agentId: ctx.agentId as AgentId | null, userId: currentUser.id as LeaseUserId },
          () =>
            assigneesAssign(currentUser, userIdSchema.parse(uid), task.id, undefined, ctx.agentId == null ? undefined : agentIdSchema.parse(ctx.agentId), {
              intent: assignIntent,
              teamScope: ctx.teamScope,
            })
        );
        if (response.status !== 200) {
          return NextResponse.json(
            {
              success: false,
              error: (response.json as { message?: string }).message ?? "Assign/unassign failed",
            },
            { status: response.status }
          );
        }
        const result = response.json as AssignmentResult;
        recordAssignmentResult(result);
      }
    }

    const assignStatus = lastAssignStatus;

    const assigneeRows = await prisma.assignees.findMany({
      relationLoadStrategy: "join",
      where: {
        taskId: task.id,
        OR: [
          { agentId: null },
          { agent: boardAgentVisibilityWhere(ctx.user.id as LeaseUserId) },
        ],
      },
      select: {
        userId: true,
        user: { select: { id: true, email: true, displayName: true } },
        agent: { select: mcpVisibleAgentSelect(ctx.user.id, task.projectId) },
        agentAssigner: {
          select: mcpVisibleAgentSelect(ctx.user.id, task.projectId),
        },
      },
    });

    const assignees: McpAssigneeResponseItem[] = assigneeRows.flatMap((row) => {
      const mapped = mapTaskAssignee(row, userIdSchema.parse(ctx.user.id), task.projectId);
      return mapped ? [{ ...mapped, userId: userIdSchema.parse(row.userId) }] : [];
    });

    const sessionAgent = await getMcpSessionAgentSummary(ctx.agentId, user.id);

    void broadcastBoardChange(task.projectId as ProjectId, { originUserId: user.id as LeaseUserId });
    void broadcastTaskChange(task.id as TaskId, { originUserId: user.id as LeaseUserId });

    return NextResponse.json(
      {
        success: true,
        assignees,
        assignStatus,
        ...(assignIntent === "assign" && !hasMultipleUsers
          ? { assignmentOutcome }
          : {}),
        ...(sessionAgent ? { agent: sessionAgent } : {}),
      },
      { status: 200 }
    );
  } catch (err) {
    const identifierResponse = taskIdentifierErrorResponse(err);
    if (identifierResponse) return identifierResponse;
    reportMcpOperationCrash(request, err);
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

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}
