import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { TaskAttachmentLinkError } from "@/lib/storage/linkTaskAttachment";
import addIntoTaskDesc from '@/utils/controllers/urls/addIntoTaskDesc';
import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import type { IUrl } from "@/models/model";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

const bodySchema = z.object({
  urlsToAdd: z.array(z.custom<IUrl>((value) => typeof value === "object" && value !== null)),
  taskId: z.coerce.number().int().positive(),
});

const handler: TaskWriteRoute = async (req, authenticated) => {
  try {
    const session = authenticated ?? (await getSessionUser(req.headers));
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ message: "Missing Required Data" }, { status: 300 });
    const { urlsToAdd, taskId: parsedTaskId } = parsed.data;
    const task = await prisma.task.findFirst({
      where: { id: parsedTaskId, project: taskWriteAccessWhere(session.userId) },
      select: { id: true },
    })
    if (!task) return NextResponse.json({ message: "Task not found or access denied" }, { status: 404 });

    const response = await addIntoTaskDesc(urlsToAdd, parsedTaskId, req.method, prisma, { actorUserId: session.userId, agentId: session.agentId, entryPoint: "urls.addIntoTaskDesc" })
    return NextResponse.json(response.json, { status: response.status });
  } 
  catch (error) {
    if (isPlanLimitReachedError(error)) {
      const response = planLimitResponse(error);
      return NextResponse.json(response.body, { status: response.status });
    }
    if (error instanceof TaskAttachmentLinkError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[urls/addIntoTaskDesc] request failed", error)
    return NextResponse.json({ message: "Something went wrong!" }, { status: 500 });
  }
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => handler,
  PUT: async () => handler,
});
