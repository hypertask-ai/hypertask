import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11134_WITH_PROJECT_ACCESS_FLAG } from "@/lib/flags/definitions/htpr-11134-with-project-access";
import prisma from "@/lib/prisma";
import {
  cleanPlanningText,
  parseDateOnly,
  parseProjectHealth,
  toDateOnly,
} from "@/lib/projectPlanning";
import { broadcastBoardChange } from "@/lib/realtime/server";
import {
  getProjectCycleOverview,
  setProjectCyclesEnabled,
} from "@/lib/cycleService";
import { getProjectWhere, taskWriteAccessWhere, withProjectAccess } from "@/utils/controllers/projects/getAllIncludes";
import isProjectAdmin from "@/utils/controllers/projects/isProjectAdmin";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";

const planningBodySchema = z.object({
  projectId: z.union([z.number(), z.string()]),
  action: z.string(),
  enabled: z.boolean().optional(),
  targetDate: z.unknown().optional(),
  title: z.unknown().optional(),
  milestoneId: z.string().optional(),
  completed: z.boolean().optional(),
  health: z.unknown().optional(),
  message: z.unknown().optional(),
});

const planningSelect = {
  id: true,
  targetDate: true,
  milestones: {
    orderBy: { targetDate: "asc" as const },
    select: {
      id: true,
      title: true,
      targetDate: true,
      completedAt: true,
      createdAt: true,
    },
  },
  statusUpdates: {
    orderBy: { createdAt: "desc" as const },
    take: 20,
    select: {
      id: true,
      health: true,
      message: true,
      createdAt: true,
      author: {
        select: { id: true, displayName: true, photoURL: true },
      },
    },
  },
};

const projectIdFrom = (value: unknown) => {
  const projectId = Number(value);
  return Number.isInteger(projectId) && projectId > 0 ? projectId : null;
};

const planningResponse = async (projectId: ProjectId, userId: UserId, agentId?: AgentId) => {
  const projectPromise = prisma.project.findFirst({
    where: withProjectAccess(getProjectWhere(userId, agentId), (await isFeatureEnabled(HTPR_11134_WITH_PROJECT_ACCESS_FLAG, userId))
      ? withProjectAccess(getProjectWhere(userId), { id: projectId })
      : { id: projectId, ...getProjectWhere(userId), AND: [getProjectWhere(userId, agentId)] }),
    select: planningSelect,
    relationLoadStrategy: "join",
  });
  const [project, canManage, cycles] = await Promise.all([
    projectPromise,
    isProjectAdmin(userId, projectId),
    getProjectCycleOverview(projectId as ProjectId),
  ]);
  if (!project) return null;

  return {
    ...project,
    targetDate: toDateOnly(project.targetDate),
    milestones: project.milestones
      .toSorted(
        (left, right) =>
          Number(Boolean(left.completedAt)) - Number(Boolean(right.completedAt)),
      )
      .map((milestone) => ({
        ...milestone,
        targetDate: toDateOnly(milestone.targetDate),
      })),
    canManage,
    cycles,
  };
};

const unauthorized = () =>
  NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

const invalid = (error: string) =>
  NextResponse.json({ success: false, error }, { status: 400 });

async function getPlanning(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) return unauthorized();

  const projectId = projectIdFrom(request.nextUrl.searchParams.get("projectId"));
  if (!projectId) return invalid("A valid projectId is required");

  const planning = await planningResponse(projectId as ProjectId, session.userId, session.agentId);
  if (!planning) {
    return NextResponse.json(
      { success: false, error: "Board not found or access denied" },
      { status: 404 },
    );
  }

  return NextResponse.json({ success: true, planning });
}

async function updatePlanning(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) return unauthorized();

  const parsed = planningBodySchema.safeParse(
    await request.json().catch((error: unknown) => {
      console.warn("[projects/planning] Unreadable request body", error instanceof Error ? error.name : "unknown");
      return null;
    }),
  );
  if (!parsed.success) return invalid("projectId and action are required");
  const body = parsed.data;
  const projectId = projectIdFrom(body.projectId);
  if (!projectId) {
    return invalid("projectId and action are required");
  }

  const project = await prisma.project.findFirst({
    where: withProjectAccess(getProjectWhere(session.userId, session.agentId, session.teamScope), (await isFeatureEnabled(HTPR_11134_WITH_PROJECT_ACCESS_FLAG, session.userId))
      ? withProjectAccess(getProjectWhere(session.userId), { id: projectId })
      : { id: projectId, ...getProjectWhere(session.userId), AND: [getProjectWhere(session.userId, session.agentId, session.teamScope)] }),
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json(
      { success: false, error: "Board not found or access denied" },
      { status: 404 },
    );
  }

  if (body.action !== "post_status" && !(await isProjectAdmin(session.userId, projectId))) {
    return NextResponse.json(
      { success: false, error: "Board admin access is required" },
      { status: 403 },
    );
  }

  if (body.action === "set_cycles") {
    if (body.enabled === undefined) {
      return invalid("enabled must be a boolean");
    }
    await setProjectCyclesEnabled(projectId as ProjectId, body.enabled);
  } else if (body.action === "set_target_date") {
    const targetDate = body.targetDate === null ? null : parseDateOnly(body.targetDate);
    if (body.targetDate !== null && !targetDate) {
      return invalid("targetDate must be a valid YYYY-MM-DD date or null");
    }
    await prisma.project.update({
      where: { id: projectId, AND: [taskWriteAccessWhere(session.userId, session.agentId, session.teamScope)] },
      data: { targetDate },
      select: { id: true },
    });
  } else if (body.action === "create_milestone") {
    const title = cleanPlanningText(body.title, 120);
    const targetDate = parseDateOnly(body.targetDate);
    if (!title || !targetDate) {
      return invalid("A milestone title and valid target date are required");
    }
    await prisma.projectMilestone.create({
      data: { projectId, title, targetDate, createdById: session.userId },
      select: { id: true },
    });
  } else if (body.action === "toggle_milestone") {
    if (body.milestoneId === undefined || body.completed === undefined) {
      return invalid("milestoneId and completed are required");
    }
    const result = await prisma.projectMilestone.updateMany({
      where: { id: body.milestoneId, projectId },
      data: { completedAt: body.completed ? new Date() : null },
    });
    if (result.count === 0) {
      return NextResponse.json(
        { success: false, error: "Milestone not found" },
        { status: 404 },
      );
    }
  } else if (body.action === "delete_milestone") {
    if (body.milestoneId === undefined) {
      return invalid("milestoneId is required");
    }
    const result = await prisma.projectMilestone.deleteMany({
      where: { id: body.milestoneId, projectId },
    });
    if (result.count === 0) {
      return NextResponse.json(
        { success: false, error: "Milestone not found" },
        { status: 404 },
      );
    }
  } else if (body.action === "post_status") {
    const health = parseProjectHealth(body.health);
    const message = cleanPlanningText(body.message, 2000);
    if (!health || !message) {
      return invalid("A valid health and update message are required");
    }
    await prisma.projectStatusUpdate.create({
      data: { projectId, health, message, authorId: session.userId },
      select: { id: true },
    });
  } else {
    return invalid("Unknown planning action");
  }

  broadcastBoardChange(projectId as ProjectId, { originUserId: session.userId as UserId });
  const planning = await planningResponse(projectId as ProjectId, session.userId, session.agentId);
  return NextResponse.json({ success: true, planning });
}

const agentScoped = (handler: (request: NextRequest) => Promise<NextResponse>) =>
  (request: NextRequest) => withAgentScopeRequest(request, () => handler(request));

export const GET = agentScoped((request) => getPlanning(request));
export const POST = agentScoped((request) => updatePlanning(request));
