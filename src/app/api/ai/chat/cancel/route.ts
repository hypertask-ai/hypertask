import type { AgentId, UserId } from "@/lib/ids";
import { loadSidebarChatRequest } from "@/lib/agents/chatAccess";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getAiRequestUser, getCliBearerChatUser } from "@/app/api/ai/_lib/requestUser";
import { loadActingAgent } from "@/lib/ai/tools/helpers";
import { requestAiChatCancellation } from "../stream/streamLease";

export const maxDuration = 60;

const cancelSchema = z.object({
  session_id: z.string().uuid(),
  assistant_message_id: z.string().uuid(),
  stream_id: z.string().uuid(),
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function POST(request: NextRequest) {
  const user = (await getAiRequestUser(request)) ?? (await getCliBearerChatUser(request, "chat-cancel"));
  if (!user?.id) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

  const parsed = cancelSchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn("[ai/chat/cancel] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
    return null;
  }));
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: "A valid session_id is required" }, { status: 400 });
  }

  const [sidebarAccessResult, actingAgentResult] = await Promise.allSettled([
    loadSidebarChatRequest(request, parsed.data.session_id, { userId: user.id as UserId }),
    loadActingAgent(parsed.data.session_id, user.id as UserId),
  ]);
  const sidebarAccess = settledValue(sidebarAccessResult);
  if (!sidebarAccess.ok) return NextResponse.json({ success: false, error: sidebarAccess.error }, { status: sidebarAccess.status });

  try {
    const actingAgent = settledValue(actingAgentResult);
    const cancellationResult = await requestAiChatCancellation(
      user.id as UserId,
      parsed.data.session_id,
      parsed.data.assistant_message_id,
      parsed.data.stream_id,
      undefined,
      actingAgent?.id as AgentId | undefined,
    );
    if (cancellationResult === "limited") {
      return NextResponse.json(
        { success: false, status: "limited", error: "Too many Stop requests" },
        { status: 429 },
      );
    }
    if (cancellationResult === "unknown") {
      return NextResponse.json(
        { success: false, status: "unknown", error: "This reply is not active" },
        { status: 409 },
      );
    }
    if (cancellationResult === "completed") {
      return NextResponse.json(
        { success: false, status: "completed", error: "This reply already completed" },
        { status: 409 },
      );
    }
    return NextResponse.json({ success: true, status: "cancelling" });
  } catch (error) {
    await reportError({
      message: error instanceof Error ? error.message : "AI request failed",
      stack: error instanceof Error ? error.stack : undefined,
      url: "/api/ai/chat/cancel",
      source: "handled",
      extra: { stage: "cancel" },
    });
    console.error("[ai/chat/cancel] cancellation unavailable", error);
    return NextResponse.json(
      { success: false, error: "Cancellation is temporarily unavailable" },
      { status: 503 },
    );
  }
}
