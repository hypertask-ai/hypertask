import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { validateProjectMemberIds } from "@/lib/mcp/tasks/services";
import { isAgentOnBoard } from "@/utils/controllers/agents/boardMembers";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId } from "@/lib/ids";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { sectionAutoAssignSchema } from "@/lib/api/bodySchemas";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const body = await request.json().catch((error: unknown) => {
    console.warn("[sections/auto-assign] Unreadable request body", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const invalidSelection = () =>
    NextResponse.json(
      {
        success: false,
        error: "sectionId and one valid auto-assign member, agent, or clear selection are required",
      },
      { status: 400 }
    );
  const parsed = sectionAutoAssignSchema.safeParse(body);
  if (!parsed.success) return invalidSelection();
  const { sectionId, autoAssignUserId, autoAssignAgentId } = parsed.data;
  if (autoAssignUserId !== null && autoAssignAgentId !== null) {
    return invalidSelection();
  }

  const section = await prisma.section.findFirst({
    where: {
      id: sectionId,
      deleted: false,
      project: getProjectWhere(session.userId),
    },
    select: { id: true, projectId: true },
  });

  if (!section) {
    return NextResponse.json(
      { success: false, error: "Column not found or access denied" },
      { status: 404 }
    );
  }

  if (autoAssignUserId !== null) {
    const memberCheck = await validateProjectMemberIds(section.projectId, [
      autoAssignUserId,
    ]);
    if (memberCheck.error) {
      return NextResponse.json(
        { success: false, error: memberCheck.error.message },
        { status: memberCheck.error.status }
      );
    }
    if (memberCheck.invalidIds.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Auto-assign user must be a member of this board",
        },
        { status: 400 }
      );
    }
  }

  const [visibleAgent, agentOnBoard] =
    autoAssignAgentId === null
      ? [null, true]
      : await Promise.all([
          prisma.agent.findFirst({
            where: {
              id: autoAssignAgentId,
              ...boardAgentVisibilityWhere(session.userId as UserId),
            },
            select: { id: true },
          }),
          isAgentOnBoard(section.projectId, autoAssignAgentId),
        ]);
  if (autoAssignAgentId !== null && (!agentOnBoard || !visibleAgent)) {
    return NextResponse.json(
      { success: false, error: "Auto-assign agent must be active on this board" },
      { status: 400 },
    );
  }

  await prisma.section.update({
    where: { id: section.id },
    data: { autoAssignUserId, autoAssignAgentId },
    select: { id: true },
  });

  return NextResponse.json({
    success: true,
    sectionId: section.id,
    autoAssignUserId,
    autoAssignAgentId,
  });
}
