import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import changeNotificationStatus from "@/utils/controllers/notifications/changeNotificationStatus";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const body = z.object({ notification: z.boolean() }).safeParse(await request.json());
    if (!body.success) return NextResponse.json({ status: 400, json: { message: JSON.stringify(body.error) } });
    return NextResponse.json(await changeNotificationStatus(session.userId, body.data.notification));
  },
}, { authorizationEndpoint: "shared-session" });
