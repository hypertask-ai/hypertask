import { NextResponse } from "next/server";
import { z } from "zod";
import { announcementAdminDenial } from "@/lib/admin/requireAnnouncementAdmin";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { createAnnouncement } from "@/utils/controllers/announcements/createAnnouncement";

export const runtime = "nodejs";

const bodySchema = z.object({ jsonBody: z.unknown().optional() });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  OPTIONS: async () => async () => new NextResponse(null, { status: 200 }),
  "*": async () => async () =>
    NextResponse.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "POST" } }),
  POST: async () => async (request) => {
    try {
      const denial = await announcementAdminDenial(request.headers.get("authorization"));
      if (denial) return NextResponse.json({ error: denial.error }, { status: denial.status });
      const { jsonBody } = bodySchema.parse(await request.json());
      return NextResponse.json({ message: "Success", result: await createAnnouncement({ body: jsonBody }) });
    } catch (error) {
      console.error("[admin/postAnnouncement] request failed", error);
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
}, { authenticate: async () => null });
