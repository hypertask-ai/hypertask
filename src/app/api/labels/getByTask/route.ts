import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export const runtime = "nodejs";

async function handler(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

  const taskIdParam = new URL(request.url).searchParams.get("taskId");
  if (!taskIdParam) return NextResponse.json({ message: "Missing Required Information" }, { status: 400 });

  const taskId = parseInt(taskIdParam);
  const task = await prisma.task.findFirst({
    where: { id: taskId, project: projectContentAccessWhere(session.userId) },
    select: { id: true },
  });
  if (!task) return NextResponse.json({ message: "Task not found" }, { status: 404 });

  const taskLabels = await prisma.taskLabel.findMany({
    where: { taskId },
    include: { label: true },
    relationLoadStrategy: "join",
  });
  return NextResponse.json(taskLabels);
}

export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as PATCH, handler as DELETE, handler as OPTIONS };
