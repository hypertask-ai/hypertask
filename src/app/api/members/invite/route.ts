import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { GUEST_FORBIDDEN_MESSAGE, isGuestRequest } from "@/lib/demo/guestGuard";
import membersInvite from "@/utils/controllers/members/invite";

export const runtime = "nodejs";

const inviteBodySchema = z.object({
  projectId: z.custom<number>((value) => value == null || typeof value !== "object").default(0),
  inviteKey: z.string().min(1),
});

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, authenticated) => {
    try {
      if (await isGuestRequest({ cookies: request.cookies ?? {} })) {
        return NextResponse.json({ message: GUEST_FORBIDDEN_MESSAGE }, { status: 403 });
      }
      const session = authenticated ?? (await getSessionUser(request.headers));
      if (!session) {
        return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
      }
      const parsed = inviteBodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json({ message: "Missing required information" }, { status: 400 });
      }
      const { projectId, inviteKey } = parsed.data;
      const response = await membersInvite(session.userId, projectId, inviteKey);
      return NextResponse.json(response.json, { status: response.status === 403 ? 403 : 200 });
    } catch (error) {
      console.error("[members/invite] request failed");
      return NextResponse.json({ message: JSON.stringify(error) }, { status: 400 });
    }
  },
});
