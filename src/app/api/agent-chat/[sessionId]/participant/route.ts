import { z } from "zod";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { NextRequest, NextResponse } from "next/server";
import {
  ensureChatParticipant,
  loadUserAgentChatSession,
  sidebarChatProjectId,
} from "@/lib/agents/chatAccess";

export const runtime = "nodejs";

const MAX_DRAFT_LENGTH = 8000;
const bodySchema = z.object({
  draft: z.string().max(MAX_DRAFT_LENGTH).nullable().optional(),
  read: z.boolean().optional(),
  lastReadAt: z.unknown().optional(),
}).strict();

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const sessionUser = await getSessionUser(request.headers);
    const userId = sessionUser?.userId as UserId | undefined;
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { sessionId } = await params;
    const body = await request.json().catch((error: unknown) => {
      console.warn("[agent-chat/participant] unreadable request body", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      const draftIssue = parsed.error.issues.find((issue) => issue.path[0] === "draft");
      let error = "Nothing to update";
      if (draftIssue) {
        error = draftIssue.code === "too_big"
          ? `Draft must be at most ${MAX_DRAFT_LENGTH} characters`
          : "Draft must be text or null";
      }
      return NextResponse.json({ success: false, error }, { status: 400 });
    }
    const hasDraft = "draft" in parsed.data;
    const draft = parsed.data.draft;
    const nextDraft =
      typeof draft === "string" && draft.trim() !== "" ? draft : null;
    const markRead = parsed.data.read === true;
    if (!hasDraft && !markRead) {
      return NextResponse.json(
        { success: false, error: "Nothing to update" },
        { status: 400 }
      );
    }

    const access = await loadUserAgentChatSession({
      sessionId,
      userId,
      sidebarProjectId: sidebarChatProjectId(request.headers),
      actingAgentId: sessionUser?.agentId,
      select: {},
    });
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error },
        { status: access.status }
      );
    }

    await ensureChatParticipant(access.session.id, userId);
    const where = { sessionId_userId: { sessionId: access.session.id, userId } };
    const participantSelect = { draft: true, lastReadAt: true } as const;
    const updatedDraft = hasDraft
      ? (await prisma.chatSessionParticipant.update({
          where,
          data: { draft: nextDraft },
          select: participantSelect,
        })) ?? null
      : null;
    if (markRead) {
      const now = new Date();
      const updated = await prisma.chatSessionParticipant.updateManyAndReturn({
        where: {
          sessionId: access.session.id,
          userId,
          OR: [{ lastReadAt: null }, { lastReadAt: { lt: now } }],
        },
        data: { lastReadAt: now },
        select: participantSelect,
      });
      if (updated[0]) {
        return NextResponse.json({ success: true, participant: updated[0] });
      }
    }
    const participant = updatedDraft ?? await prisma.chatSessionParticipant.findUnique({
      where,
      select: participantSelect,
    });

    return NextResponse.json({ success: true, participant });
  } catch (error: any) {
    console.error("🚀 ~ PATCH ~ Error updating agent chat participant", error);

    return NextResponse.json(
      {
        success: false,
        error: "Failed to update agent chat participant",
      },
      { status: 500 }
    );
  }
}
