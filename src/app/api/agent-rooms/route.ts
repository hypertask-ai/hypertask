import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { AGENT_ROOM_DAILY_TURN_BUDGET } from "@/lib/agents/roomPolicy";

export const runtime = "nodejs";

const bodySchema = z.object({
  projectId: z.coerce.number().int().positive().max(2147483647),
}).strict();

async function roomUser(request: NextRequest) {
  return (await getSessionUser(request.headers))?.userId ?? null;
}

export async function GET(request: NextRequest) {
  const userId = await roomUser(request);
  if (!userId) {
    return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
  }
  const projects = await prisma.project.findMany({
    relationLoadStrategy: "join",
    where: { status: "Normal", ...getProjectWhere(userId) },
    orderBy: [{ title: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      title: true,
      agentRoom: { select: { id: true } },
      members: {
        where: {
          status: "Accepted",
          agentId: { not: null },
          agent: { revokedAt: null, archivedAt: null },
        },
        orderBy: { agent: { displayName: "asc" } },
        select: {
          agent: {
            select: { id: true, displayName: true, photoURL: true },
          },
        },
      },
    },
  });
  return NextResponse.json({
    success: true,
    rooms: projects.map((project) => ({
      id: project.agentRoom?.id ?? null,
      projectId: project.id,
      name: project.title ?? project.name,
      agents: project.members.flatMap(({ agent }) => (agent ? [agent] : [])),
    })),
  });
}

export async function POST(request: NextRequest) {
  const userId = await roomUser(request);
  if (!userId) {
    return NextResponse.json({ success: false, error: "Not found" }, { status: 404 });
  }
  const body = await request.json().catch((error: unknown) => {
    console.warn("[agent-rooms] unreadable request body", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "projectId must be a positive integer" },
      { status: 400 },
    );
  }
  const { projectId } = parsed.data;
  const project = await prisma.project.findFirst({
    where: { id: projectId, status: "Normal", ...getProjectWhere(userId) },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json(
      { success: false, error: "Board not found" },
      { status: 404 },
    );
  }
  const room = await prisma.agentRoom.upsert({
    where: { projectId },
    update: {},
    create: { projectId, dailyTurnBudget: AGENT_ROOM_DAILY_TURN_BUDGET },
    select: { id: true, projectId: true },
  });
  return NextResponse.json({ success: true, room });
}
