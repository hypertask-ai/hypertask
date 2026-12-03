import { NextRequest, NextResponse } from "next/server";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG } from "@/lib/flags/keys";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { getAgentConnectCardState } from "@/lib/onboarding/agentConnection";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

export async function GET(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session || session.agentId) {
    return NextResponse.json({ eligible: false }, { status: 401 });
  }
  const viewerId = session.userId;
  const deferInboxAndFinalDups = await isFeatureEnabled(HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG, viewerId);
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
  const [realTaskCount, section] = await Promise.all([
    prisma.task.count({ where: { projectId, id: { not: starterTaskId }, project: projectContentAccessWhere(session.userId, session.agentId, session.teamScope) } }),
    prisma.section.findFirst({ where: { id: sectionId, projectId }, select: { id: true } }),
  ]);
  const eligible = !!section && realTaskCount === 0;
  if (request.nextUrl.searchParams.get("connectOverlay") === "1") {
    if (!eligible) return NextResponse.json({ eligible: false });
    const connection = await getAgentConnectCardState(session.userId);
    return NextResponse.json({ eligible: connection.eligible && !connection.connected && !connection.dismissed && connection.boardId === projectId, sectionId });
  }
  if (deferInboxAndFinalDups) {
    const connection = await getAgentConnectCardState(viewerId);
    const overlayEligible = connection.eligible && !connection.connected && !connection.dismissed && connection.boardId === projectId;
    return NextResponse.json({ eligible, starterTaskId, sectionId, connectOverlay: { eligible: eligible && overlayEligible, sectionId } });
  }
  return NextResponse.json({ eligible, starterTaskId, sectionId });
}
