import { z } from "zod";
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateAgentRunRequest,
  browserMutationIsSameOrigin,
  selectAgentRunActivity,
} from "@/lib/agentRuns/service";
import {
  AgentRunActivityInProgressError,
  AgentRunActivityInputError,
  AgentRunNotActiveError,
  AgentRunSelectionConflictError,
  AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH,
} from "@/lib/agentRuns/model";
import { checkMcpRateLimit } from "@/lib/mcp/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const selectionSchema = z.object({ value: z.string().trim().min(1).max(AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH) }).strict();

const noStore = (
  body: Record<string, unknown>,
  status = 200,
  retryAfterSeconds?: number,
) =>
  NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...(retryAfterSeconds
        ? { "Retry-After": String(retryAfterSeconds) }
        : {}),
    },
  });

export async function POST(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; activityId: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest, {
    params,
  }: { params: Promise<{ id: string; activityId: string }> }) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;

  try {
    const principal = await authenticateAgentRunRequest(request);
    if (!principal) {
      return noStore(
        { success: false, error: "Invalid or missing authentication" },
        401,
      );
    }
    if (principal.source !== "browser") {
      return noStore(
        { success: false, error: "Selecting an option requires a browser session" },
        403,
      );
    }
    if (principal.credentialSource !== "cli-bearer" && !browserMutationIsSameOrigin(request)) {
      return noStore({ success: false, error: "Cross-origin request rejected" }, 403);
    }

    const parsed = selectionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new AgentRunActivityInputError(parsed.error.issues.some((issue) => issue.code === "invalid_type" || issue.code === "unrecognized_keys")
        ? "value is required"
        : `value must be 1 to ${AGENT_RUN_ACTIVITY_OPTION_MAX_LENGTH} characters`);
    }
    const selectedValue = parsed.data.value;
    const { id, activityId } = await params;
    const result =
      id.trim() && activityId.trim()
        ? await selectAgentRunActivity(
            principal,
            id.trim(),
            activityId.trim(),
            selectedValue,
          )
        : null;
    if (!result) {
      return noStore({ success: false, error: "Activity not found" }, 404);
    }
    return noStore({ success: true, ...result });
  } catch (error) {
    if (error instanceof AgentRunActivityInputError) {
      return noStore({ success: false, error: error.message }, 400);
    }
    if (error instanceof AgentRunActivityInProgressError) {
      return noStore(
        { success: false, error: error.message, retryable: true },
        503,
        1,
      );
    }
    if (
      error instanceof AgentRunSelectionConflictError ||
      error instanceof AgentRunNotActiveError
    ) {
      return noStore({ success: false, error: error.message }, 409);
    }
    console.error("[agent-run] activity selection failed", error);
    return noStore({ success: false, error: "Failed to select run activity" }, 500);
  }

  })(request, {
    params,
  })
}
