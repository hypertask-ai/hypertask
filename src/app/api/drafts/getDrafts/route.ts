import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";
import getDraftsController from "@/utils/controllers/drafts/getDraftsController";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const body = z.object({ taskId: z.union([z.number(), z.string()]) }).safeParse(await request.json());
    if (!body.success || !body.data.taskId) return NextResponse.json({ message: "Missing TaskId" }, { status: 400 });
    try {
      const task = await prisma.task.findFirst({ where: { id: Number(body.data.taskId), project: projectContentAccessWhere(session.userId) }, select: { id: true } });
      if (!task) return NextResponse.json({ message: "Task not found" }, { status: 404 });
      return NextResponse.json(await getDraftsController(task.id, session.userId));
    } catch (error) {
      console.error("[drafts/getDrafts] request failed");
      return NextResponse.json(error, { status: 500 });
    }
  },
}, { authorizationEndpoint: "shared-session" });
