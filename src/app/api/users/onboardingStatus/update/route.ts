import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const body = z.object({ setting: z.boolean().optional(), userId: z.unknown().optional() }).safeParse(await request.json());
    if (!body.success) return NextResponse.json({ message: JSON.stringify(body.error) }, { status: 400 });
    if (Number(body.data.userId ?? session.userId) !== session.userId) return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    try {
      return NextResponse.json(await prisma.userSetting.update({ where: { userId: session.userId }, data: { onboardingTourStatus: body.data.setting } }));
    } catch (error) {
      console.error("[users/onboardingStatus/update] request failed");
      return NextResponse.json({ message: JSON.stringify(error) }, { status: 400 });
    }
  },
}, { authorizationEndpoint: "shared-session" });
