import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

const renameTeamSchema = z.looseObject({
  teamId: z.string().min(1),
  updatedTitle: z.string().trim().min(1),
});

const renameTeam: TaskWriteRoute = async (request, session) => {
  if (!session) {
    return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
  }

  const parsed = renameTeamSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ message: "Missing required data" }, { status: 400 });
  }
  const { teamId, updatedTitle } = parsed.data;

  const team = await prisma.team.findUnique({
    relationLoadStrategy: "join",
    where: { id: teamId },
    select: { googleAccount: { select: { userId: true } } },
  });
  if (!team) return NextResponse.json({ message: "Team not found" }, { status: 404 });
  if (team.googleAccount.userId !== session.userId) {
    return NextResponse.json({ message: "Only the team owner can rename it" }, { status: 403 });
  }

  const renamed = await prisma.team.updateMany({
    where: { id: teamId, googleAccount: { userId: session.userId } },
    data: { title: updatedTitle },
  });
  if (renamed.count !== 1) {
    return NextResponse.json({ message: "Only the team owner can rename it" }, { status: 403 });
  }

  return NextResponse.json({ message: "success" });
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers(
  { POST: async () => renameTeam },
  { authorizationEndpoint: "shared-session" },
);
