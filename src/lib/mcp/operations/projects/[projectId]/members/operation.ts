import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { parseInt32IdOrNaN } from "@/lib/mcp/parseInt32Id";
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit, readMcpRouteJsonBody as readJsonBody } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10265_AGENT_SELF_JOIN_FLAG } from "@/lib/flags/definitions/htpr-10265-agent-self-join";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import { getProjectMembers } from "@/utils/controllers/projects/getProjectMembers";
import prisma from "@/lib/prisma";
import { addMemberController } from "@/pages/api/invite/createInviteLink";
import { addAgentToBoard, addAgentToBoardAsSelf } from "@/utils/controllers/agents/boardMembers";
import { addExistingUserToProject } from "@/utils/controllers/members/addExistingUserToProject";
import { AgentBoardInviteScopeError, assertAgentBoardInviteScope, checkAgentBoardDelegation } from "@/lib/mcp/agents/delegatedAccess";
import { requireRole } from "@/lib/mcp/agents/scopes";
import isProjectAdmin from "@/utils/controllers/projects/isProjectAdmin";

import {
  mcpAddedMemberResponse,
  mcpPendingInviteResponse,
  resolveMcpAddMemberTarget,
} from "@/lib/mcp/projects/addMemberTarget";

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function GET(request: NextRequest, props: { params: Promise<{ projectId: `${ProjectId}` | string }> }) {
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
    const user = ctx.user;
    const projectId = parseInt32IdOrNaN(params.projectId);
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: "project_id must be a positive integer",
          details: { field: "project_id", code: "invalid_format" },
          code: "invalid_field",
        },
        { status: 400 }
      );
    }

    const requestingUserId = user.id;
    const [accessResult, membersResult] = await Promise.allSettled([
      validateProjectAccess(projectId as ProjectId, user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope),
      getProjectMembers(projectId, undefined, requestingUserId),
    ]);
    const access = settledValue(accessResult);
    if (access.error) {
      const message =
        access.error.status === 403
          ? "User does not have permission to view members of this project"
          : access.error.message;
      return NextResponse.json(
        {
          success: false,
          error: message,
        },
        { status: access.error.status }
      );
    }

    const result = settledValue(membersResult);
    if (result.error) {
      return NextResponse.json(
        {
          success: false,
          error: result.error.message,
        },
        { status: result.error.status }
      );
    }

    return NextResponse.json(
      {
        success: true,
        members: result.members,
        projectId,
      },
      { status: 200 }
    );
  } catch (err) {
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

export async function POST(request: NextRequest, props: { params: Promise<{ projectId: `${ProjectId}` | string }> }) {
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
    const user = ctx.user;
    const projectId = parseInt32IdOrNaN(params.projectId) as ProjectId;
    if (isNaN(projectId) || projectId <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: "project_id must be a positive integer",
          details: { field: "project_id", code: "invalid_format" },
          code: "invalid_field",
        },
        { status: 400 }
      );
    }

    const parsedBody = await readJsonBody<{ userToAdd?: unknown }>(request)
    if (!parsedBody.ok) return parsedBody.response
    const body = parsedBody.body
    const target = resolveMcpAddMemberTarget(body.userToAdd);

    if (target.kind === "invalid") {
      return NextResponse.json(
        {
          success: false,
          error: target.reason,
          details: { field: "userToAdd", code: "invalid_type" },
        },
        { status: 400 }
      );
    }

    const selfJoin = ctx.agentId != null &&
      target.kind === "agent" &&
      target.agentId === ctx.agentId &&
      await isFeatureEnabled(HTPR_10265_AGENT_SELF_JOIN_FLAG, user.id);

    const [accessResult, isAdminResult] = await Promise.allSettled([
      validateProjectAccess(projectId as ProjectId, user.id as UserId, selfJoin ? null : ctx.agentId as AgentId | null, ctx.teamScope),
      selfJoin ? false : isProjectAdmin(user.id, projectId),
    ]);
    const access = settledValue(accessResult);
    if (access.error && !selfJoin) {
      const message =
        access.error.status === 403
          ? "User does not have permission to add members to this project"
          : access.error.message;
      return NextResponse.json(
        {
          success: false,
          error: message,
        },
        { status: access.error.status }
      );
    }

    if (!selfJoin && !settledValue(isAdminResult)) {
      return NextResponse.json(
        {
          success: false,
          error: "Only the board owner or a project admin can add members",
        },
        { status: 403 }
      );
    }

    if (ctx.agentId && !selfJoin) {
      const [delegationResult, scopeResult] = await Promise.allSettled([
        target.kind === "agent"
          ? checkAgentBoardDelegation(ctx, target.agentId, { projectId })
          : requireRole(ctx, "admin"),
        assertAgentBoardInviteScope(prisma.member, projectId, user.id as UserId, ctx.agentId as AgentId),
      ]);
      const delegationError = settledValue(delegationResult);
      if (delegationError) return delegationError;
      settledValue(scopeResult);
    }

    if (target.kind === "agent") {
      const result = selfJoin
        ? await addAgentToBoardAsSelf(projectId, target.agentId, ctx.user.id)
        : await addAgentToBoard(projectId, target.agentId, ctx.user.id, ctx.agentId);

      if (!result.ok) {
        return NextResponse.json(
          {
            success: false,
            error: result.message,
          },
          { status: result.status }
        );
      }

      return NextResponse.json(
        {
          success: true,
          projectId,
          status: "added",
          agent: {
            id: result.member.agent.id,
            displayName: result.member.agent.displayName,
          },
        },
        { status: 200 }
      );
    }

    if (target.kind === "user_id") {
      const result = await addExistingUserToProject(projectId, target.userId, ctx.user.id, ctx.agentId);
      if (!result.ok) {
        return NextResponse.json(
          {
            success: false,
            error: result.message,
          },
          { status: result.status }
        );
      }
      return NextResponse.json(
        mcpAddedMemberResponse(projectId, result.outcome, result.member as typeof result.member & { userId: UserId }),
        { status: 200 }
      );
    }

    const emailToAdd = target.email;
    const existingEmailUser = await prisma.user.findFirst({
      relationLoadStrategy: "join",
      where: { email: emailToAdd },
      select: {
        id: true,
        displayName: true,
        email: true,
        members: {
          where: { projectId, agentId: null },
          select: { id: true },
          take: 1,
        },
      },
    });
    const existingEmailMember = existingEmailUser?.members[0] ?? null;

    const result = await addMemberController(ctx.user.id, projectId, [emailToAdd], ctx.agentId);

    if (result.status !== 200) {
      return NextResponse.json(
        {
          success: false,
          error: result.json,
        },
        { status: result.status }
      );
    }

    const [pendingInviteResult, addedEmailMemberResult] = await Promise.allSettled([
      prisma.invite.findFirst({
        where: {
          projectId,
          expired: false,
          emails: { has: emailToAdd },
        },
        orderBy: { invitedAt: "desc" },
        select: { id: true },
      }),
      existingEmailUser && !existingEmailMember
        ? prisma.member.findFirst({
            where: { projectId, userId: existingEmailUser.id, agentId: null },
            select: { id: true },
          })
        : null,
    ]);

    const pendingInvite = settledValue(pendingInviteResult);
    if (pendingInvite) {
      return NextResponse.json(
        mcpPendingInviteResponse(projectId, pendingInvite.id),
        { status: 200 }
      );
    }

    if (existingEmailUser) {
      const member = existingEmailMember ?? settledValue(addedEmailMemberResult);
      if (member) {
        return NextResponse.json(
          mcpAddedMemberResponse(
            projectId,
            existingEmailMember ? "already_member" : "added",
            {
              id: member.id,
              userId: existingEmailUser.id as UserId,
              displayName: existingEmailUser.displayName,
              email: existingEmailUser.email,
            },
          ),
          { status: 200 }
        );
      }
    }

    return NextResponse.json(
      {
        success: false,
        error:
          "Invite did not create a pending invite or add the user as a member",
      },
      { status: 500 }
    );
  } catch (err) {
    if (err instanceof AgentBoardInviteScopeError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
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
