import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { TaskAttachmentLinkError } from "@/lib/storage/linkTaskAttachment";
import type { IUrl } from "@/models/model";
import addIntoTask from '@/utils/controllers/urls/addIntoTask';
import prisma from "@/lib/prisma";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const addUrlsSchema = z.looseObject({ urlsToAdd: z.custom<IUrl[]>().optional(), commentId: z.unknown().optional() });

const addUrls: TaskWriteRoute = async (request, session) => {
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  try {
    const parsed = addUrlsSchema.safeParse(await request.json());
    const urlsToAdd = parsed.data?.urlsToAdd;
    const parsedCommentId = Number(parsed.data?.commentId)
    if (!urlsToAdd || !Number.isInteger(parsedCommentId) || parsedCommentId <= 0) {
      return NextResponse.json({ message: "Missing Required Data" }, { status: 300 });
    }
    const comment = await prisma.comment.findFirst({
      where: {
        id: parsedCommentId,
        task: { project: taskWriteAccessWhere(session.userId) },
      },
      select: { id: true, taskId: true },
    })
    if (!comment) return NextResponse.json({ message: "Comment not found" }, { status: 404 });

    const response = await addIntoTask(urlsToAdd.map((url) => ({ ...url, TaskId: comment.taskId })), parsedCommentId, request.method, prisma, { actorUserId: session.userId, agentId: session.agentId, entryPoint: "urls.addIntoTask" })
    return NextResponse.json(response.json, { status: response.status });
  } catch (error) {
    if (isPlanLimitReachedError(error)) {
      const response = planLimitResponse(error);
      return NextResponse.json(response.body, { status: response.status });
    }
    if (error instanceof TaskAttachmentLinkError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[urls/addIntoTask] request failed", error)
    return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  "*": async () => addUrls,
});
