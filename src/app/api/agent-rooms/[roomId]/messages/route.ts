import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { loadUserAgentRoom } from "@/lib/agents/roomAccess";
import type { UserId } from "@/lib/ids";
import {
  AgentRoomError,
  createHumanAgentRoomMessage,
} from "@/lib/agents/roomService";
import type { UserId } from "@/lib/ids";

export const runtime = "nodejs";

const bodySchema = z.object({
  text: z.string().refine((value) => value.trim().length >= 1 && value.trim().length <= 8000),
  ticketNumber: z.string().nullable().optional(),
}).strict();

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ roomId: string }> },
) {
  try {
    const userId = (await getSessionUser(request.headers))?.userId as UserId | undefined;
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
    const body = await request.json().catch((error: unknown) => {
      console.warn("[agent-rooms/messages] unreadable request body", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Message must be 1 to 8000 characters" },
        { status: 400 },
      );
    }
    const message = await createHumanAgentRoomMessage({
      roomId,
      userId,
      text: parsed.data.text,
      ticketNumber: parsed.data.ticketNumber ?? null,
    });
    return NextResponse.json({ success: true, message });
  } catch (error) {
    console.error("[agent-room] send failed", error);
    const status = error instanceof AgentRoomError ? error.status : 500;
    return NextResponse.json(
      {
        success: false,
        error: error instanceof AgentRoomError ? error.message : "Failed to send message",
      },
      { status },
    );
  }
}
