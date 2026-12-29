import { Prisma, Status } from "@prisma/client";

import prisma from "@/lib/prisma";
import { FREE_BOARD_LIMIT } from "@/lib/freePlanLimits";
import { subscriptionStatusGrantsAccess } from "@/lib/subscriptionAccess";
import { assertBoardRoom, isFreeScope, isPlanLimitsEnabled, lockPlanLimitScope, scopeForProject, type PlanLimitContext } from "@/lib/planLimits";
import { isTeamComped } from "@/lib/teamComp";

export { FREE_BOARD_LIMIT };
export const FREE_BOARD_LIMIT_MESSAGE = `Free plan includes ${FREE_BOARD_LIMIT} boards. Upgrade to create more.`;

export class BoardLimitReachedError extends Error {
  constructor() {
    super(FREE_BOARD_LIMIT_MESSAGE);
    this.name = "BoardLimitReachedError";
  }
}

export class DeletedBoardError extends Error {
  constructor() {
    super("Deleted boards cannot be archived or restored.");
    this.name = "DeletedBoardError";
  }
}

export function isDeletedBoardError(error: unknown): error is DeletedBoardError {
  return error instanceof DeletedBoardError || (error instanceof Error && error.name === "DeletedBoardError");
}

export function isOverFreeBoardLimit(
  ownedBoards: number,
  hasPaidPlan: boolean,
): boolean {
  return !hasPaidPlan && ownedBoards >= FREE_BOARD_LIMIT;
}

export async function hasPaidPlan(userId: number): Promise<boolean> {
  const teams = await prisma.team.findMany({
    relationLoadStrategy: "join",
    where: {
      OR: [{ googleAccount: { userId } }, { members: { some: { userId } } }],
    },
    select: {
      id: true,
      compedUntil: true,
      subscriptionPlan: { select: { subscriptionStatus: true } },
    },
  });

  return teams.some(
    (team) =>
      isTeamComped(team) ||
      team.subscriptionPlan.some((plan) => subscriptionStatusGrantsAccess(plan.subscriptionStatus)),
  );
}

export async function isBoardLimitReached(userId: number): Promise<boolean> {
  if (await isPlanLimitsEnabled(userId)) return false;
  const [ownedBoards, paid] = await Promise.all([
    prisma.project.count({ where: { ownerId: userId, status: Status.Normal } }),
    hasPaidPlan(userId),
  ]);
  return isOverFreeBoardLimit(ownedBoards, paid);
}

export async function assertBoardQuota(userId: number): Promise<void> {
  if (await isBoardLimitReached(userId)) {
    throw new BoardLimitReachedError();
  }
}

async function findLiveProject(tx: Prisma.TransactionClient, projectId: number) {
  let project: { teamId: string | null; ownerId: number; status: Status } | null;
  try {
    project = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { teamId: true, ownerId: true, status: true },
    });
  } catch (error) {
    if ((error as { code?: unknown })?.code === "P2025") throw new DeletedBoardError();
    throw error;
  }
  if (!project || project.status === Status.Deleted) throw new DeletedBoardError();
  return project;
}

export async function updateProjectStatus(
  projectId: number,
  status: "Normal" | "Archive",
  context: PlanLimitContext,
  options?: { archiveNotifications?: boolean; omitSelect?: boolean },
) {
  const checkPlanLimits = status === "Normal" && (await isPlanLimitsEnabled(context.actorUserId));

  return prisma.$transaction(async (tx) => {
    if (checkPlanLimits) {
      const destination = await findLiveProject(tx, projectId);
      const destinationScope = scopeForProject(destination);
      if (await isFreeScope(destinationScope)) await lockPlanLimitScope(tx, destinationScope);
    }
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`);
    }
    const project = await findLiveProject(tx, projectId);
    if (status === "Normal" && project.status !== Status.Normal && checkPlanLimits) {
      await assertBoardRoom(tx, scopeForProject(project), 1, context);
    }
    const updateTasks = () => {
      if (status === "Archive") {
        return tx.task.updateMany({ where: { projectId, status: "Normal" }, data: { status: "Archive", archivedAt: null } });
      }
      if (project.status === Status.Archive) {
        return tx.task.updateMany({ where: { projectId, status: "Archive", archivedAt: null }, data: { status: "Normal" } });
      }
      return undefined;
    };
    await Promise.all([
      options?.archiveNotifications
        ? tx.notification.updateMany({ where: { projectId }, data: { status: "Archive" } })
        : undefined,
      updateTasks(),
    ]);
    if (options?.omitSelect) {
      return tx.project.update({ where: { id: projectId }, data: { status } });
    }
    return tx.project.update({
      where: { id: projectId },
      data: { status },
      select: { id: true, name: true, title: true, status: true },
    });
  });
}
