import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import membersShare from "@/utils/controllers/members/share";

export const runtime = "nodejs";

const shareBodySchema = z.object({ shareId: z.string().min(1) });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, authenticated) => {
    try {
      const session = authenticated ?? (await getSessionUser(request.headers));
      if (!session) {
        return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
      }
      const parsed = shareBodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json({ message: "Missing required information" }, { status: 400 });
      }
      const response = await membersShare(session.userId, parsed.data.shareId);
      return NextResponse.json(response.json, { status: response.status });
    } catch {
      console.error("[members/share] request failed");
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
});
