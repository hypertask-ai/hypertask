import type { AgentId, ProjectId, SectionId, UserId } from '@/lib/ids';
import { refusalOf, refusalResponse } from '@/lib/api/refusal';
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { findTaskByIdentifier as resolveTaskByIdentifier, taskIdentifierErrorResponse } from "@/lib/mcp/tasks/resolveTask";
import { findIdParamOutOfRange, idOutOfRangeMessage } from "@/lib/mcp/listParams";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, mcpRouteUnauthorizedResponse as mcpUnauthorizedResponse, withMcpRouteMutationLease as withAdoptedAgentMutationLease } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import { getMcpSessionAgentSummary } from "@/lib/mcp/agents";
import prisma from "@/lib/prisma";
import { mapTaskToDetail, taskDetailInclude } from "@/lib/mcp/tasks/mappers";
import { nameMovedTicketKeys } from "@/lib/mcp/tasks/previousTicketNumbers";
import { moveTaskToDifferentBoard } from "@/utils/controllers/tasks/moveToDifferentBoard";
import { getProjectWhere, projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  validateProjectAccess,
  getSectionForTask,
} from "@/lib/mcp/tasks/services";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { getAccessibleAgentBoard } from "@/utils/controllers/agents/boardMembers";
import { buildFieldError } from '@/lib/mcp/fieldError';
import { readTaskWriteBody } from '@/lib/mcp/registry/task-write-body';


interface MoveTaskBody {
  task_id?: number;
  ticket_number?: string;
  project_id?: number;
  unique_index?: number;
  target_project_id: number;
  target_section_id?: number;
}

const ACCEPTED_FIELDS: readonly (keyof MoveTaskBody)[] = ['task_id', 'ticket_number', 'project_id', 'unique_index', 'target_project_id', 'target_section_id'];

async function findTaskByIdentifier(
  user: { id: number },
  agentId: AgentId | null | undefined,
  options: {
    task_id?: number | null;
    ticket_number?: string | null;
    unique_index?: number | null;
    project_id?: number | null;
  },
  teamScope?: AgentTokenTeamScope | null,
) {
  const { task_id, ticket_number, unique_index, project_id } = options;

  if (task_id) {
    const task = await prisma.task.findFirst({
      where: {
        id: task_id,
        status: { not: "Deleted" },
        project: getProjectWhere(user.id, agentId, teamScope),
      },
      select: { id: true, projectId: true },
    });
    return task;
  }

  if (ticket_number) {
    const reference = String(ticket_number).trim();
    const task = await prisma.task.findFirst({
      where: {
        ticketNumber: reference,
        status: { not: "Deleted" },
        project: getProjectWhere(user.id, agentId, teamScope),
      },
      select: { id: true, projectId: true },
    });
    if (task) return task;

    if (/^\d+$/.test(reference)) {
      return prisma.task.findFirst({
        where: {
          uniqueIndex: Number(reference),
          status: { not: "Deleted" },
          ...(project_id ? { projectId: project_id } : {}),
          project: getProjectWhere(user.id, agentId, teamScope),
        },
        select: { id: true, projectId: true },
      });
    }

    return typeof resolveTaskByIdentifier === "function"
      ? resolveTaskByIdentifier(user, { ticket_number: reference, project_id: project_id ?? null }, agentId, undefined, teamScope)
      : null;
  }

  if (
    unique_index != null &&
    project_id != null
  ) {
    const task = await prisma.task.findFirst({
      where: {
        projectId: project_id,
        uniqueIndex: unique_index,
        status: { not: "Deleted" },
        project: getProjectWhere(user.id, agentId, teamScope),
      },
      select: { id: true, projectId: true },
    });
    if (task) return task;
    return typeof resolveTaskByIdentifier === "function"
      ? resolveTaskByIdentifier(user, { unique_index, project_id }, agentId, undefined, teamScope)
      : null;
  }

  return null;
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;
    const ctx = await validateMcpAuth(request);
    if (!ctx) {
      return await mcpUnauthorizedResponse(request);
    }
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;
    const user = ctx.user;
    let body: MoveTaskBody;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid request body",
          message: "Request body must be valid JSON",
        },
        { status: 400 }
      );
    }

    const read = readTaskWriteBody(body, ACCEPTED_FIELDS, {});
    if (!read.ok) return NextResponse.json(read.refused, { status: 400 });

    const {
      task_id,
      ticket_number,
      project_id,
      unique_index,
      target_project_id,
      target_section_id,
    } = body;

    if (!target_project_id || typeof target_project_id !== "number") {
      return NextResponse.json(
        {
          success: false,
          error: "target_project_id is required and must be a number",
        },
        { status: 400 }
      );
    }

    const outOfRange = findIdParamOutOfRange({ task_id, project_id, unique_index, target_project_id, target_section_id });
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: "invalid_field" },
        { status: 400 }
      );
    }

    const methodCount = [
      !!task_id,
      !!ticket_number,
      !!project_id && unique_index != null,
    ].filter(Boolean).length;

    if (methodCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Exactly one of task_id, ticket_number, or (project_id + unique_index) is required",
        },
        { status: 400 }
      );
    }

    if (methodCount > 1) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Cannot provide multiple identification methods. Use exactly one: task_id, ticket_number, or (project_id + unique_index)",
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

    if (ticket_number && /^\d+$/.test(String(ticket_number).trim()) && findIdParamOutOfRange({ ticket_number: Number(ticket_number) })) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage("ticket_number"), code: "invalid_field" },
        { status: 400 }
      );
    }

    return await withIdempotentResponse(
      { request, operation: 'move_task', ctx, projectId: target_project_id, requestBody: body },
      async (keepClaim) => {
    const taskRef = await findTaskByIdentifier(user, ctx.agentId, {
      task_id: task_id ?? null,
      ticket_number: ticket_number ?? null,
      unique_index: unique_index ?? null,
      project_id: project_id ?? null,
    }, ctx.teamScope);

    if (!taskRef) {
      return NextResponse.json(
        {
          success: false,
          error: "Task not found or access denied",
        },
        { status: 404 }
      );
    }

    const taskState = await prisma.task.findFirst({
      where: { id: taskRef.id, project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
      select: { status: true },
    });
    if (taskState?.status === "Archive") {
      return NextResponse.json(
        {
          success: false,
          error: "Archived tasks cannot move to another board. Unarchive them first.",
          code: "task_archived",
        },
        { status: 409 }
      );
    }

    if (ctx.agentId) {
      const acceptedMembership = await prisma.member.findFirst({
        where: {
          projectId: target_project_id,
          agentId: ctx.agentId,
          status: "Accepted",
          agent: { revokedAt: null },
        },
        select: { id: true },
      });
      const targetBoard = acceptedMembership
        ? null
        : await prisma.project.findFirst({
            where: {
              AND: [
                { id: target_project_id, status: { in: ["Normal", "Archive"] } },
                {
                  OR: [
                    projectContentAccessWhere(user.id),
                    {
                      members: {
                        some: { agentId: ctx.agentId, agent: { userId: user.id, revokedAt: null } },
                      },
                    },
                  ],
                },
              ],
            },
            select: { id: true },
          });
      if (targetBoard) {
        const requestableBoard = await getAccessibleAgentBoard(target_project_id, user.id, null, ctx.teamScope);
        const canRequestAccess = Boolean(
          requestableBoard?.teamId && (!ctx.teamScope || ctx.teamScope.teamId === requestableBoard.teamId),
        );
        const boardAccessGuidance = canRequestAccess;
        return NextResponse.json(
          {
            ...buildFieldError("forbidden", "target_project_id", "Permission error"),
            message: boardAccessGuidance
              ? `This agent is not a member of this board. Request access with the hypertask_request_board_access tool (project_id ${target_project_id}); your owner approves it in Inbox → Decisions.`
              : "This agent is not a member of this board. Ask the board owner to add it.",
          },
          { status: 403 }
        );
      }
    }

    const [targetAccessRead, sectionRead, userRead] = await Promise.allSettled([
      (async () => validateProjectAccess(target_project_id as ProjectId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope, { refuseArchivedBoard: true }))(),
      (async () => getSectionForTask(
        target_project_id as ProjectId,
        target_section_id as SectionId | undefined,
        user.id as UserId
      ))(),
      (async () => prisma.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          email: true,
          displayName: true,
          photoURL: true,
        },
      }))(),
    ]);

    const targetAccess = settledValue(targetAccessRead);
    if (targetAccess.error) {
      return NextResponse.json(
        {
          success: false,
          error: targetAccess.error.message,
        },
        { status: targetAccess.error.status }
      );
    }

    const sectionResult = settledValue(sectionRead);
    if (sectionResult.error) {
      return NextResponse.json(
        {
          success: false,
          error: sectionResult.error.message,
        },
        { status: sectionResult.error.status }
      );
    }

    const targetSectionId = sectionResult.section!.id;

    const userObj = settledValue(userRead);

    if (!userObj) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 }
      );
    }

    const currentUser = {
      id: userObj.id,
      email: userObj.email ?? "",
      displayName: userObj.displayName ?? undefined,
      photoURL: userObj.photoURL ?? undefined,
      uid: "",
      stripe_customer_id: "",
      joinedAt: new Date(),
      UserSettingId: "",
      UserSetting: {
        id: "",
        userId: userObj.id,
        notification: true,
        favorites: [],
        onboardingTourStatus: false,
        onboardingTutorialStatus: false,
        trialStatus: false,
      },
    };

    const result = await withAdoptedAgentMutationLease(
      prisma,
      { agentId: ctx.agentId as AgentId | null, userId: currentUser.id as UserId },
      () =>
        moveTaskToDifferentBoard({
          taskId: taskRef.id,
          targetProjectId: target_project_id,
          targetSectionId,
          currentProjectId: taskRef.projectId,
          currentUser,
          agentId: ctx.agentId, teamScope: ctx.teamScope,
          expectedStatus: taskState?.status,
        })
    );

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
        },
        { status: result.statusCode ?? 500 }
      );
    }

    keepClaim();
    void broadcastBoardChange(taskRef.projectId as ProjectId, { originUserId: user.id as UserId });
    void broadcastBoardChange(target_project_id as ProjectId, { originUserId: user.id as UserId });

    const fullTaskRead = prisma.task.findUnique({
      relationLoadStrategy: "join",
      where: { id: taskRef.id, project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
      include: taskDetailInclude(user.id as UserId),
    });

    const [fullTask, sessionAgent] = await Promise.all([
      fullTaskRead,
      getMcpSessionAgentSummary(ctx.agentId, user.id),
    ]);
    const agentField = sessionAgent ? { agent: sessionAgent } : {};
    const mapped = mapTaskToDetail(fullTask ?? result.task!, user.id as UserId);
    const [task] = await nameMovedTicketKeys(user.id as UserId, [mapped]);

    return NextResponse.json(
      {
        success: true,
        task,
        message: "Task moved successfully",
        ...agentField,
      },
      { status: 200 }
    );
      },
    );
  } catch (err) {
    if (isPlanLimitReachedError(err)) {
      const refusal = planLimitResponse(err);
      return NextResponse.json(refusal.body, { status: refusal.status });
    }
    const identifierResponse = taskIdentifierErrorResponse(err);
    if (identifierResponse) return identifierResponse;
    const refusal = refusalOf(err);
    if (refusal) return refusalResponse(refusal);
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
