import type { ProjectId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { taskWriteRoute, type TaskWriteRoute } from "./route";
import { permanentlyDeleteTask } from "@/utils/controllers/tasks/invokeTaskDelete";
import prisma from "@/lib/prisma";
import { anyStatus } from "@/lib/db/softDeleteReads";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { getSessionUser } from "@/lib/auth/getSessionUser";

const route = taskWriteRoute({
  schema: z.custom<{ parsedTaskId: number }>((body) => {
    const parsedTaskId = (body as { parsedTaskId?: unknown } | null | undefined)?.parsedTaskId;
    return typeof parsedTaskId === "number" && Number.isInteger(parsedTaskId) && parsedTaskId >= 0;
  }),
  validationMessage: "Missing required information",
  operation: async ({ parsedTaskId }, session) => {
    const visibleTask = await prisma.task.findFirst({
      where: {
        id: parsedTaskId,
        project: taskWriteAccessWhere(session.userId),
        ...anyStatus,
      },
      select: { projectId: true, status: true },
    });
    if (!visibleTask)
      return NextResponse.json({ message: "Task not found or access denied" }, { status: 404 });
    if (visibleTask.status !== "Deleted")
      return NextResponse.json({ message: "Task is not in the trash" }, { status: 409 });
    const invokeDelete = await permanentlyDeleteTask(
      parsedTaskId,
      session.userId,
    );

    if (invokeDelete === "success") {
      void broadcastBoardChange(visibleTask.projectId as ProjectId);
      return NextResponse.json({ message: "Success" }, { status: 200 });
    }
    return NextResponse.json({ message: "Task is being restored or permanently deleted" }, { status: 409 });
  },
});

export const DELETE: TaskWriteRoute = async (request, session) => {
  try {
    const values = request.query ? request.query.taskId : new URL(request.url!).searchParams.getAll("taskId");
    const taskId = request.query ? values : (values?.length === 1 ? values[0] : values?.length ? values : undefined);
    const parsedTaskId = Number(taskId);
    if (!Number.isInteger(parsedTaskId) || parsedTaskId < 0) {
      return NextResponse.json({ message: "Missing required information" }, { status: 400 });
    }
    session ??= (await getSessionUser(request.headers)) ?? undefined;
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    return await route({ headers: request.headers, json: async () => ({ parsedTaskId }) }, session);
  } catch (error) {
    console.log(error);
    return NextResponse.json(error, { status: 500 });
  }
};
