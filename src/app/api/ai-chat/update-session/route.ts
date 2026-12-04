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

const updateSessionSchema = z.object({
  sessionId: z.string().min(1),
  title: z.string(),
});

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

    let body: Awaited<ReturnType<typeof request.json>>;
    const result = await readJsonBody<typeof body>({
      json: async () => {
        try {
          body = await request.json();
          return body;
        } catch (error) {
          throw error;
        }
      },
    } as Request, {
      invalidJson: () => NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 }),
      invalidObject: () => NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 }),
    });
    if (!result.ok) {
      return result.response;
    }
    {
      const parsed = updateSessionSchema.safeParse(result.body);
      if (!parsed.success) {
        return NextResponse.json(
          { success: false, error: "sessionId and title are required" },
          { status: 400 },
        );
      }
      body = parsed.data;
    }
    const { sessionId, title } = body;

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
