import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, session) => {
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = z.object({ draftId: z.coerce.number().int().positive() }).safeParse(await request.json());
    if (!body.success) return NextResponse.json({ error: "Invalid draft id" }, { status: 400 });
    try {
      const { count } = await prisma.drafts.updateMany({ where: { id: body.data.draftId, userId: session.userId, type: "Comment" }, data: { saved: true } });
      if (count === 0) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
      return NextResponse.json({ success: true });
    } catch (error) {
      console.error("[Archive draft] Error:", error);
      return NextResponse.json({ error: "Could not archive draft" }, { status: 500 });
    }
  },
}, { methodNotAllowed: { error: "Method not allowed" }, authorizationEndpoint: "shared-session" });
