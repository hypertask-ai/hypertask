import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";

const bodySchema = z.object({
  userId: z.unknown().optional(),
  teamId: z.unknown().optional(),
});

const reply = (message: string, status: number) => NextResponse.json({ message }, { status });

const addLastActiveAt: TaskWriteRoute = async (request) => {
  try {
    const session = await getSessionUser(request.headers);
    if (!session) return reply("Unauthorized", 401);

    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return reply("Missing required information", 400);
    const { userId: bodyUserId, teamId } = parsed.data;
    if (bodyUserId != null && Number(bodyUserId) !== session.userId) return reply("Forbidden", 403);
    if (bodyUserId == null && !teamId) return reply("Missing required information", 400);
    if (teamId && !(await hasTeamMembershipAccess(session.userId, String(teamId)))) return reply("Forbidden", 403);

    const activity = bodyUserId != null
      ? await prisma.user_Activity.update({
          where: { userId: session.userId },
          data: { lastActiveAt: new Date() },
        })
      : await prisma.team_Activity.update({
          where: { teamId: String(teamId) },
          data: { lastActiviyAt: new Date() },
        });
    return NextResponse.json(activity);
  } catch (error) {
    console.error("[activity/addLastActiveAt] request failed", error);
    return reply("Internal Server Error", 500);
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers(
  { POST: async () => addLastActiveAt },
  { authenticate: async () => null },
);
