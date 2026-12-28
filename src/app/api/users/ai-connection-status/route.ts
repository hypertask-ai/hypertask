import { NextRequest, NextResponse } from "next/server";

import { getCurrentUserFromCookies } from "@/app/api/ai/_lib/editorAi";
import { dismissAgentConnectCard, getAgentConnectCardState, getFirstAgentConnection } from "@/lib/onboarding/agentConnection";
import type { UserId } from "@/lib/ids";

export const runtime = "nodejs";

const DEFAULT_LOOKBACK_MS = 15 * 60 * 1000;

export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUserFromCookies();
    if (typeof user?.id !== "number") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const mode = request.nextUrl.searchParams.get("mode");
    if (mode === "first" || mode === "overlay") {
      return NextResponse.json(await getAgentConnectCardState(user.id as UserId));
    }

    const since = request.nextUrl.searchParams.get("since");
    const sinceDate = since ? new Date(since) : new Date(Date.now() - DEFAULT_LOOKBACK_MS);
    if (Number.isNaN(sinceDate.getTime())) {
      return NextResponse.json({ error: "Invalid since date" }, { status: 400 });
    }
    const match = await getFirstAgentConnection(user.id as UserId, sinceDate);
    const status = { connected: !!match, at: match?.at, client: match?.client };
    return NextResponse.json(status);
  } catch {
    console.error("GET [users/ai-connection-status] failed");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST() {
  try {
    const user = await getCurrentUserFromCookies();
    if (typeof user?.id !== "number") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await dismissAgentConnectCard(user.id as UserId);
    return NextResponse.json({ success: true });
  } catch {
    console.error("POST [users/ai-connection-status] failed");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
