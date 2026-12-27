import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { leaveTeam } from "@/utils/controllers/teams/leave";

export const runtime = "nodejs";

const removeTeamMemberBodySchema = z.object({
  teamId: z.string().min(1),
  userId: z.unknown().refine(Boolean),
});

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, authenticated) => {
    const session = authenticated ?? (await getSessionUser(request.headers));
    if (!session) {
      return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
    }
    const parsed = removeTeamMemberBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ message: "Missing required information" }, { status: 400 });
    }
    const targetUserId = Number(parsed.data.userId);
    if (!Number.isInteger(targetUserId)) {
      return NextResponse.json({ message: "Invalid userId" }, { status: 400 });
    }
    const response = await leaveTeam(parsed.data.teamId, targetUserId, session.userId);
    return NextResponse.json(response.json, { status: response.status });
  },
}, { authorizationEndpoint: "shared-session" });
