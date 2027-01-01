import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { ProjectId, UserId } from "@/lib/ids";

const projectMuteBodySchema = z.object({
  projectId: z.union([z.number(), z.string()]).refine((value) => {
    const projectId = Number(value);
    return Number.isInteger(projectId) && projectId > 0;
  }),
  muted: z.boolean(),
});

const parseProjectId = (value: unknown): number | null => {
  const projectId = Number(value);
  return Number.isInteger(projectId) && projectId > 0 ? projectId : null;
};

async function accessibleProject(userId: UserId, projectId: ProjectId) {
  return prisma.project.findFirst({
    where: { id: projectId, ...projectContentAccessWhere(userId) },
    select: { id: true },
  });
}

export async function GET(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const projectId = parseProjectId(
    request.nextUrl.searchParams.get("projectId"),
  );
  if (!projectId) {
    return NextResponse.json({ error: "Invalid project ID" }, { status: 400 });
  }

  const [project, mute] = await Promise.all([
    accessibleProject(session.userId as UserId, projectId as ProjectId),
    prisma.projectMute.findUnique({
      where: { projectId_userId: { projectId, userId: session.userId } },
      select: { id: true },
    }),
  ]);

  if (!project) {
    return NextResponse.json(
      { error: "Board not found or access denied" },
      { status: 404 },
    );
  }

  return NextResponse.json({ muted: Boolean(mute) });
}

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = projectMuteBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn("[notifications/project-mute] unreadable request body", { errorName: error instanceof Error ? error.name : "unknown" });
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid board mute preference" },
      { status: 400 },
    );
  }
  const projectId = Number(parsed.data.projectId);
  const muted = parsed.data.muted;

  if (!(await accessibleProject(session.userId as UserId, projectId as ProjectId))) {
    return NextResponse.json(
      { error: "Board not found or access denied" },
      { status: 404 },
    );
  }

  if (muted) {
    await prisma.projectMute.upsert({
      where: { projectId_userId: { projectId, userId: session.userId } },
      update: {},
      create: { projectId, userId: session.userId },
      select: { id: true },
    });
  } else {
    await prisma.projectMute.deleteMany({
      where: { projectId, userId: session.userId },
    });
  }

  return NextResponse.json({ muted });
}
