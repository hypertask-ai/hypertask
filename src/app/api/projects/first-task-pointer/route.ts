import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getAgentConnectCardState } from "@/lib/onboarding/agentConnection";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { generalConfig } from "@/lib/configs/general.config";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10418_STARTER_CARDS_FLAG } from "@/lib/flags/definitions/htpr-10418-starter-cards";

const STARTER_CARD_TITLES = ["Try assigning this task to your agent", "Press C to add a real task"];

export async function GET(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session || session.agentId) {
    return NextResponse.json({ eligible: false }, { status: 401 });
  }
  const projectId = Number(request.nextUrl.searchParams.get("projectId"));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    return NextResponse.json({ eligible: false }, { status: 400 });
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, ownerId: session.userId, seeded: true, status: "Normal", AND: [projectContentAccessWhere(session.userId, session.agentId, session.teamScope)] },
    select: { firstTaskPointerTaskId: true, firstTaskPointerSectionId: true, firstRealTaskCreatedAt: true },
  });
  if (!project) return NextResponse.json({ eligible: false }, { status: request.nextUrl.searchParams.get("connectOverlay") === "1" ? 200 : 404 });
  const starterTaskId = project.firstTaskPointerTaskId;
  const sectionId = project.firstTaskPointerSectionId;
  if (!starterTaskId || !sectionId || project.firstRealTaskCreatedAt) {
    return NextResponse.json({ eligible: false });
  }
  const accessWhere = projectContentAccessWhere(session.userId, session.agentId, session.teamScope);
  const twoCardStarterEnabled = await isFeatureEnabled(HTPR_10418_STARTER_CARDS_FLAG, session.userId);
  const [realTaskCount, section] = await Promise.all([
    prisma.task.count({
      where: twoCardStarterEnabled
        ? { projectId, id: { not: starterTaskId }, NOT: { OR: [{ userId: generalConfig.hyperAiId }, { title: { in: STARTER_CARD_TITLES } }] }, project: accessWhere }
        : { projectId, id: { not: starterTaskId }, project: accessWhere },
    }),
    prisma.section.findFirst({ where: { id: sectionId, projectId }, select: { id: true } }),
  ]);
  const eligible = !!section && realTaskCount === 0;
  if (request.nextUrl.searchParams.get("connectOverlay") === "1") {
    if (!eligible) return NextResponse.json({ eligible: false });
    const connection = await getAgentConnectCardState(session.userId);
    return NextResponse.json({ eligible: connection.eligible && !connection.connected && !connection.dismissed && connection.boardId === projectId, sectionId });
  }
  return NextResponse.json({ eligible, starterTaskId, sectionId });
}
