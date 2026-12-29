import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { loadUserAgentRoom } from "@/lib/agents/roomAccess";
import type { UserId } from "@/lib/ids";
import { AgentRoomError, listAgentRoom } from "@/lib/agents/roomService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ roomId: string }> },
) {
  try {
    const userId = (await getSessionUser(request.headers))?.userId;
    if (!userId) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { roomId } = await params;
    if (!(await loadUserAgentRoom(roomId, userId as UserId))) {
      return NextResponse.json(
        { success: false, error: "Room not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ success: true, ...(await listAgentRoom(roomId)) });
  } catch (error) {
    console.error("[agent-room] load failed", error);
    const status = error instanceof AgentRoomError ? error.status : 500;
    return NextResponse.json(
      {
        success: false,
        error: error instanceof AgentRoomError ? error.message : "Failed to load room",
      },
      { status },
    );
  }
}
