import type { ChatTicketGroupReferences } from "@/models/model";
import type { ToolExecution } from "@/lib/ai/chatStream/types";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import type { ProjectId, UserId } from "@/lib/ids";
import { NextRequest } from "next/server";
import { createAgentForUser } from "@/lib/mcp/agents/create";
import { revokeAgentForUser } from "@/lib/mcp/agents/revoke";
import { requireCrossMessageConfirmation } from "@/lib/ai/bulkConfirmation";
import { type HeartbeatTurnMetadata } from "@/lib/nativeAgent/heartbeatTurnEnvelope";
import { toolStatus } from "@/lib/ai/tools/metadata";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";
import { AuthedUser, ToolExecutionRecorder, ToolStartRecorder } from "@/lib/ai/chatStream/types";
import { ChatRequest, SendSse } from "@/lib/ai/chatStream/request";

import { createTaskAssigneeMutation } from "./taskAssignees";

export type ProvisionalTicketState = { title: string; description: string; projectId: ProjectId };

export interface ToolContextOptions {
  actingAgentId?: string | null;
  recordToolStart?: ToolStartRecorder;
  heartbeatTurn?: HeartbeatTurnMetadata;
  abortSignal?: AbortSignal;
  inlineAgentImagesEnabled?: boolean;
  teamScope?: AgentTokenTeamScope | null;
  skillDraftsEnabled?: boolean;
  ticketRows?: TicketRowsSink;
  docsRoutingEnabled?: boolean;
  teamSettingsChatEnabled?: boolean;
}

export function createToolContext(
  user: AuthedUser,
  body: ChatRequest,
  send: SendSse,
  recordToolExecution: ToolExecutionRecorder,
  options: ToolContextOptions = {},
) {
  const {
    actingAgentId = null,
    recordToolStart,
    heartbeatTurn,
    abortSignal,
    inlineAgentImagesEnabled = false,
    teamScope,
    skillDraftsEnabled = false,
    ticketRows = { executions: [], setGroups: () => undefined },
    docsRoutingEnabled = false,
    teamSettingsChatEnabled = false,
  } = options;
  if (actingAgentId && teamScope === undefined) throw new Error("Agent team scope is unavailable");
  const requestingUserId = user.id;
  const sendStatus = (toolName: string) => {
    const content = toolStatus[toolName];
    if (content) send("status", { content });
  };

  const bulkPreviewsIssued = new Set<string>();
  const creationScreenshotsUsed = new Set<string>();
  const provisionalTickets = new Map<number, ProvisionalTicketState>();
  const bulkScopePreviews = new Map<string, { pending: number; changed: boolean }>();
  const confirmationSessionId = body.session_id ?? "no-session";
  const invokeAgentManagementHandler = async (
    operation: "create" | "revoke",
    input: Record<string, unknown>
  ) => {
    const request = new NextRequest(
      "http://localhost/api/mcp/admin/agents",
      {
        method: operation === "create" ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
    const response =
      operation === "create"
        ? await createAgentForUser(request, user)
        : await revokeAgentForUser(request, user);
    return sanitizeForJson(await response.json());
  };

  const requireAccountManagementConfirmation = async (
    operation: string,
    input: Record<string, unknown>,
    confirmed: boolean | undefined,
    message: string
  ) => {
    const outcome = await requireCrossMessageConfirmation({
      userId: user.id as UserId,
      sessionId: confirmationSessionId,
      operationKey: `account-management:${operation}:${JSON.stringify(input)}`,
      confirmed,
      previewsIssuedThisRequest: bulkPreviewsIssued,
    });
    return outcome === "preview"
      ? sanitizeForJson({
        success: false,
        confirmation_required: true,
        message:
          `${message} Nothing has been changed yet. ` +
          "End your turn now and ask the user to confirm. Only after they say yes in a new message, repeat this exact tool call with confirmed=true.",
      })
      : null;
  };
  const mutateTaskAssignees = createTaskAssigneeMutation({ user, actingAgentId, requestingUserId, confirmationSessionId, bulkPreviewsIssued, bulkScopePreviews });
  return { provisionalTickets, docsRoutingEnabled, teamSettingsChatEnabled, ticketRows, skillDraftsEnabled, bulkScopePreviews, teamScope: teamScope ?? null, inlineAgentImagesEnabled, abortSignal, user, body, send, recordToolExecution, actingAgentId, recordToolStart, heartbeatTurn, requestingUserId, sendStatus, bulkPreviewsIssued, creationScreenshotsUsed, confirmationSessionId, invokeAgentManagementHandler, requireAccountManagementConfirmation, mutateTaskAssignees };
}

export type TicketRowsSink = { executions: ToolExecution[]; setGroups: (groups: ChatTicketGroupReferences) => void };

export type ToolContext = ReturnType<typeof createToolContext>;
