import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { getUserAnnouncements } from "@/utils/controllers/users/getAnnouncements";

export const runtime = "nodejs";

const markReadSchema = z.object({ announcementIds: z.array(z.number().int()) });

const unauthorized = () =>
  NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => async (request, authenticated) => {
    const session = authenticated ?? (await getSessionUser(request.headers));
    if (!session) return unauthorized();
    try {
      const announcements = await getUserAnnouncements(session.userId);
      return NextResponse.json(announcements, { status: announcements ? 200 : 404 });
    } catch {
      console.error("[users/announcements/getUserAnnouncements] request failed");
      return NextResponse.json(null, { status: 500 });
    }
  },
  POST: async () => async (request, authenticated) => {
    const session = authenticated ?? (await getSessionUser(request.headers));
    if (!session) return unauthorized();
    const parsed = markReadSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ message: "Bad request. missing info" }, { status: 400 });
    }
    const updated = await prisma.userAnnouncement.updateMany({
      where: { userId: session.userId, announcementId: { in: parsed.data.announcementIds } },
      data: { readAt: new Date() },
    });
    return NextResponse.json(updated);
  },
}, { authorizationEndpoint: "shared-session" });
