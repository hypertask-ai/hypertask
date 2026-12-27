import { NextResponse } from "next/server";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import fetchUrls, { resolveTicketUrls } from "@/utils/controllers/urls/fetchUrls";

export const runtime = "nodejs";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  GET: async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { taskId, commentId } = request.query ?? {};
    if (!taskId) return NextResponse.json({ message: "User id is required" }, { status: 400 });
    try {
      const task = await prisma.task.findFirst({ where: { id: parseInt(String(taskId)), project: projectContentAccessWhere(session.userId) }, select: { id: true } });
      if (!task) return NextResponse.json({ message: "Task not found" }, { status: 404 });
      const { status, json } = await fetchUrls(taskId, commentId?.toString(), true);
      const urls = status === 200 && Array.isArray(json) ? await resolveTicketUrls(json, session.userId) : json;
      return NextResponse.json(urls, { status });
    } catch (error) {
      console.error("[urls/fetchUrls] request failed");
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
}, { authorizationEndpoint: "shared-session" });
