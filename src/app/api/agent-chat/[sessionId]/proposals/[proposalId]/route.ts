import type { ProjectId, SectionId, UserId, AgentId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { withAgentScopeRequest, prepareAgentScope } from "@/lib/auth/agentScope";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { NextRequest, NextResponse } from "next/server";
import { loadUserAgentChatSession, sidebarChatProjectId } from "@/lib/agents/chatAccess";
import { AGENT_CHAT_EVENT, broadcast, userChannel } from "@/lib/realtime/server";
import { getAgentRole } from "@/lib/mcp/agents/scopes";
import { getSectionForTask, validateProjectAccess } from "@/lib/mcp/tasks/services";
import { createTaskCore } from "@/utils/controllers/tasks/createTaskCore";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  chatProposalDescriptionHtml,
  chatTicketProposalSelect,
  serializeChatTicketProposal,
  type ChatTicketProposalRow,
} from "@/lib/agents/chatTicketProposal";

export const runtime = "nodejs";

const CONFIRM_LEASE_MS = 60_000;
const bodySchema = z.object({ action: z.enum(["confirm", "dismiss"]) }).strict();

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function updateProposalAndRead(
  where: Prisma.ChatTicketProposalWhereInput,
  data: Prisma.ChatTicketProposalUncheckedUpdateManyInput
) {
  if (typeof prisma.chatTicketProposal.updateManyAndReturn === "function") {
    const rows = await prisma.chatTicketProposal.updateManyAndReturn({
      where,
      data,
      select: chatTicketProposalSelect,
    });
    return { count: rows.length, row: rows[0] ?? null };
  }
  const result = await prisma.chatTicketProposal.updateMany({ where, data });
  return { count: result.count, row: null };
}

async function confirmProposal(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string; proposalId: string }> }
) {
  try {
    const sessionUser = await getSessionUser(request.headers);
    const userId = sessionUser?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { sessionId, proposalId } = await params;
    const body = await request.json().catch((error: unknown) => {
      console.warn("[agent-chat/proposals] unreadable request body", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "action must be confirm or dismiss" },
        { status: 400 }
      );
    }

    const { action } = parsed.data;

    const access = await loadUserAgentChatSession({
      sessionId,
      userId,
      sidebarProjectId: sidebarChatProjectId(request.headers),
      actingAgentId: sessionUser?.agentId,
      select: { agent: { select: { id: true, displayName: true } } },
    });
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error },
        { status: access.status }
      );
    }
    const session = access.session;
    if (!session.agent) {
      return NextResponse.json(
        { success: false, error: "Session not found" },
        { status: 404 }
      );
    }
    const agentId = access.agentId;
    const [scopeResult, proposalResult] = await Promise.allSettled([
      (async () => prepareAgentScope(userId, agentId))(),
      (async () =>
        prisma.chatTicketProposal.findFirst({
          where: { id: proposalId, message: { sessionId: session.id } },
          select: chatTicketProposalSelect,
        }))(),
    ]);
    settledValue(scopeResult);
    const proposal = settledValue(proposalResult);
    if (!proposal) {
      return NextResponse.json(
        { success: false, error: "Proposal not found" },
        { status: 404 }
      );
    }

    const notifyOtherTabs = () => {
      void broadcast(userChannel(userId), AGENT_CHAT_EVENT, {
        sessionId: session.id,
      });
    };
    const reread = async () =>
      prisma.chatTicketProposal.findUnique({
        where: { id: proposal.id },
        select: chatTicketProposalSelect,
      });
    if (action === "dismiss") {
      const dismissed = await updateProposalAndRead(
        { id: proposal.id, status: { in: ["PENDING", "FAILED"] } },
        { status: "DISMISSED", dismissedAt: new Date() }
      );
      notifyOtherTabs();
      return NextResponse.json({
        success: true,
        proposal: serializeChatTicketProposal((dismissed.row ?? await reread()) as ChatTicketProposalRow | null),
      });
    }

    if (proposal.status === "DISMISSED") {
      return NextResponse.json(
        {
          success: false,
          error: "This proposal was dismissed",
          proposal: serializeChatTicketProposal(proposal as ChatTicketProposalRow),
        },
        { status: 409 }
      );
    }
    if (proposal.status === "CONFIRMED" && proposal.taskId) {
      return NextResponse.json({
        success: true,
        proposal: serializeChatTicketProposal(proposal as ChatTicketProposalRow),
      });
    }

    const claimedAt = new Date();
    const claimed = await prisma.chatTicketProposal.updateMany({
      where: {
        id: proposal.id,
        OR: [
          { status: { in: ["PENDING", "FAILED"] } },
          {
            status: "CONFIRMED",
            taskId: null,
            confirmedAt: { lt: new Date(claimedAt.getTime() - CONFIRM_LEASE_MS) },
          },
        ],
      },
      data: {
        status: "CONFIRMED",
        confirmedAt: claimedAt,
        failureMessage: null,
        failedAt: null,
      },
    });
    if (claimed.count === 0) {
      return NextResponse.json({
        success: true,
        proposal: serializeChatTicketProposal(await reread() as ChatTicketProposalRow | null),
      });
    }

    const fail = async (message: string, status: number, refusal?: ReturnType<typeof planLimitResponse>["body"]) => {
      const failed = await updateProposalAndRead(
        {
          id: proposal.id,
          status: "CONFIRMED",
          taskId: null,
          confirmedAt: claimedAt,
        },
        {
          status: "FAILED",
          failureMessage: message.slice(0, 255),
          failedAt: new Date(),
        }
      );
      notifyOtherTabs();
      return NextResponse.json(
        {
          success: false,
          error: message,
          ...refusal,
          proposal: serializeChatTicketProposal((failed.row ?? await reread()) as ChatTicketProposalRow | null),
        },
        { status }
      );
    };

    const [projectResult, roleResult, sectionResult] = await Promise.allSettled([
      validateProjectAccess(proposal.targetProjectId as ProjectId, userId, agentId as AgentId | null | undefined),
      getAgentRole({ agentId }),
      (async () =>
        getSectionForTask(
          proposal.targetProjectId as ProjectId,
          proposal.targetSectionId as SectionId,
          userId
        ))(),
    ]);
    const projectCheck = settledValue(projectResult);
    if (projectCheck.error) {
      return fail(projectCheck.error.message, projectCheck.error.status);
    }
    if (!projectCheck.project.uniqueIdentifier) {
      return fail("This board cannot create numbered tickets", 400);
    }
    if (settledValue(roleResult) === "read") {
      return fail("This agent may only read, so it cannot create tickets", 403);
    }
    const sectionCheck = settledValue(sectionResult);
    if (sectionCheck.error) {
      return fail(sectionCheck.error.message, sectionCheck.error.status);
    }

    let task;
    try {
      const created = await createTaskCore({
        creationChannel: "agent",
        title: proposal.ticketTitle,
        description: chatProposalDescriptionHtml({
          outcome: proposal.outcome,
          agentName: session.agent.displayName,
          agentRef: session.agent.id,
        }),
        userId,
        projectId: projectCheck.project.id,
        sectionId: sectionCheck.section.id,
        sectionTitle: sectionCheck.section.section_title,
        projectIdentifier: projectCheck.project.uniqueIdentifier,
      });
      task = created.task;
    } catch (error: any) {
      if (isPlanLimitReachedError(error)) {
        const refusal = planLimitResponse(error);
        return fail(error.message, refusal.status, refusal.body);
      }
      console.error("[agent-chat] confirm failed to create the ticket", error);
      return fail(error?.message || "Could not create the ticket", 500);
    }

    const attached = await updateProposalAndRead(
      {
        id: proposal.id,
        status: "CONFIRMED",
        taskId: null,
        confirmedAt: claimedAt,
      },
      { taskId: task.id }
    );
    if (attached.count === 0) {
      await prisma.task.update({
        where: { id: task.id, project: getProjectWhere(userId, agentId, sessionUser?.teamScope) },
        data: { status: "Archive", archivedAt: new Date() },
      });
      notifyOtherTabs();
      return NextResponse.json(
        {
          success: false,
          error: "This proposal changed while the ticket was being created",
          proposal: serializeChatTicketProposal(await reread() as ChatTicketProposalRow | null),
        },
        { status: 409 }
      );
    }

    notifyOtherTabs();
    return NextResponse.json({
      success: true,
      proposal: serializeChatTicketProposal((attached.row ?? await reread()) as ChatTicketProposalRow | null),
    });
  } catch (error: any) {
    console.error("🚀 ~ POST ~ Error confirming chat ticket proposal", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to update the proposal",
      },
      { status: 500 }
    );
  }
}

export const POST = (request: NextRequest, props: Parameters<typeof confirmProposal>[1]) =>
  withAgentScopeRequest(request, () => confirmProposal(request, props));
