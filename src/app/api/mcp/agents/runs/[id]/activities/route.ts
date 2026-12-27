import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  authenticateAgentRunRequest,
  createAgentRunActivity,
  listAgentRunActivities,
} from "@/lib/agentRuns/service";
import {
  AgentRunActivityConflictError,
  AgentRunActivityInProgressError,
  AgentRunActivityInputError,
  AgentRunNotActiveError,
  AgentRunWriteRoleError,
  parseAgentRunActivityInput,
} from "@/lib/agentRuns/model";
import { checkMcpRateLimit } from "@/lib/mcp/auth";
import { normalizeIdempotencyKey } from "@/lib/mcp/idempotency/idempotencyStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const activityBodySchema = z.looseObject({
  type: z.unknown().optional(),
  text: z.unknown().optional(),
  link: z.unknown().optional(),
  options: z.unknown().optional(),
  replyToMessageId: z.unknown().optional(),
});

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

async function authorize(request: NextRequest) {
  const principal = await authenticateAgentRunRequest(request);
  if (!principal) {
    return {
      response: noStore(
        { success: false, error: "Invalid or missing authentication" },
        401,
      ),
    };
  }
  return { principal };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;

  try {
    const authorization = await authorize(request);
    if (authorization.response) return authorization.response;
    const id = (await params).id.trim();
    const activities = id
      ? await listAgentRunActivities(authorization.principal!, id)
      : null;
    if (!activities) {
      return noStore({ success: false, error: "Run not found" }, 404);
    }
    return noStore({ success: true, activities });
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return noStore({ success: false, error: error.message }, 404)
    console.error("[agent-run] activity list failed", error);
    return noStore({ success: false, error: "Failed to list run activities" }, 500);
  }

  })(request, { params })
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;

  try {
    const authorization = await authorize(request);
    if (authorization.response) return authorization.response;
    const principal = authorization.principal!;
    if (principal.source !== "agent") {
      return noStore(
        { success: false, error: "Creating activities requires an agent token" },
        403,
      );
    }

    const body = activityBodySchema.safeParse(
      await request.json().catch((error: unknown) => {
        console.warn("[agent-run-activities] invalid JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
        return null;
      }),
    );
    const input = parseAgentRunActivityInput(body.success ? body.data : null);
    const idempotencyKey = normalizeIdempotencyKey(
      request.headers.get("Idempotency-Key"),
    );
    const id = (await params).id.trim();
    const result = id
      ? await createAgentRunActivity(
          principal,
          id,
          input,
          idempotencyKey,
        )
      : null;
    if (!result) {
      return noStore({ success: false, error: "Run not found" }, 404);
    }
    return noStore({ success: true, ...result });
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return noStore({ success: false, error: error.message }, 404)
    if (error instanceof AgentRunWriteRoleError) {
      return noStore({ success: false, error: error.message, code: "insufficient_scope" }, 403);
    }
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
      error instanceof AgentRunActivityConflictError ||
      error instanceof AgentRunNotActiveError
    ) {
      return noStore({ success: false, error: error.message }, 409);
    }
    if (error instanceof Error && error.message.startsWith("Idempotency-Key")) {
      return noStore({ success: false, error: error.message }, 400);
    }
    console.error("[agent-run] activity create failed", error);
    return noStore({ success: false, error: "Failed to create run activity" }, 500);
  }

  })(request, { params })
}
