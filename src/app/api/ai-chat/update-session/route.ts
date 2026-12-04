import { chatAudienceWhere } from "@/lib/agents/chatContentScope";
import { readJsonBody } from "@/lib/mcp/readJsonBody";
import { checkRestRateLimit } from "@/lib/api/rateLimit";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import prisma from "@/lib/prisma";
import { isValidUser } from "@/utils/edgeHelpers";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

export const runtime = "nodejs";

const updateSessionBodySchema = z.object({
  sessionId: z
    .string({ error: "sessionId required" })
    .trim()
    .min(1, { error: "sessionId required" }),
  title: z
    .string({ error: "title required" })
    .trim()
    .min(1, { error: "title required" }),
});

const rejected = (error: string) =>
  NextResponse.json({ success: false, error }, { status: 400 });

export async function POST(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");


    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (currentUser) {
      const limited = await checkRestRateLimit(currentUser.userId, "write");
      if (limited) return limited;
    }

    const bodyResult = await readJsonBody<unknown>(request, {
      invalidJson: () => rejected("Invalid JSON"),
      invalidObject: () => rejected("Request body must be a JSON object"),
    });
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = updateSessionBodySchema.safeParse(bodyResult.body);
    if (!parsed.success) {
      return rejected(parsed.error.issues[0]?.message ?? "Invalid request body");
    }
    const { sessionId, title } = parsed.data;

    const existingSession = await prisma.chatSession.findFirst({
      where: {
        id: sessionId,
        userId: user.id,
        ...chatAudienceWhere({ userId: user.id, agentId: currentUser?.agentId }),
      },
      select: {
        id: true,
      },
    });

    if (!existingSession) {
      return NextResponse.json(
        { success: false, error: "Session not found" },
        { status: 404 }
      );
    }

    const session = await prisma.chatSession.update({
      where: { id: sessionId },
      data: {
        title,
        updatedAt: new Date(),
      },
    });

    return NextResponse.json({ success: true, session }, { status: 200 });
  } catch (error: any) {
    console.error("🚀 ~ POST ~ Error updating chat session", error);

    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to update chat session",
      },
      { status: 500 }
    );
  }
}
