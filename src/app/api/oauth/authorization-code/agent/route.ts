import { z } from "zod";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import { readJsonBody } from "@/lib/mcp/readJsonBody";

const authorizationCodeSchema = z.object({
  code: z.string().min(1),
  agentId: z.unknown().optional(),
});
const agentIdSchema = z.string().nullish();

async function getCurrentUserFromCookies() {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    if (!userCookie?.value) return null;
    return JSON.parse(userCookie.value) as { id?: number };
  } catch (error: any) {
    console.log("🚀 ~ getCurrentUserFromCookies ~ error:", error);
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const user = currentUser
      ? currentUser.user
      : await getCurrentUserFromCookies();
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const bodyResult = await readJsonBody(request, {
      invalidJson: () =>
        NextResponse.json(
          { success: false, error: "Internal server error" },
          { status: 500 }
        ),
      invalidObject: () =>
        NextResponse.json(
          { success: false, error: "code is required" },
          { status: 400 }
        ),
    });
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = authorizationCodeSchema.safeParse(bodyResult.body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "code is required" },
        { status: 400 }
      );
    }
    const { code } = parsed.data;

    const authCode = await prisma.oAuthAuthorizationCode.findUnique({
      where: { code },
    });

    if (!authCode) {
      return NextResponse.json(
        { success: false, error: "Authorization code does not exist" },
        { status: 404 }
      );
    }

    if (authCode.used) {
      return NextResponse.json(
        { success: false, error: "Authorization code has already been used" },
        { status: 400 }
      );
    }

    if (authCode.expires_at < new Date()) {
      return NextResponse.json(
        { success: false, error: "Authorization code has expired" },
        { status: 400 }
      );
    }

    if (authCode.user_id !== user.id) {
      return NextResponse.json(
        { success: false, error: "Forbidden" },
        { status: 403 }
      );
    }

    const agentId = agentIdSchema.parse(parsed.data.agentId);
    let agentIdToSet: string | null = null;
    if (agentId != null && agentId !== "") {
      const agent = await prisma.agent.findFirst({
        where: {
          id: agentId,
          userId: user.id,
          revokedAt: null,
        },
        select: { id: true },
      });
      if (!agent) {
        return NextResponse.json(
          { success: false, error: "Invalid or revoked agent" },
          { status: 400 }
        );
      }
      agentIdToSet = agent.id;
    }

    await prisma.oAuthAuthorizationCode.update({
      where: { code },
      data: { agent_id: agentIdToSet },
    });

    return NextResponse.json({ success: true, agentId: agentIdToSet });
  } catch (error) {
    console.error("Error binding/clearing agent_id on auth code:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
