import { enqueueBoardCreated, processAnalyticsIntentSoon } from "@/lib/telemetry/savedWork";
import { Status } from "@prisma/client";

import { verifySession } from "@/lib/auth/session";
import { isSessionTokenRevoked } from "@/lib/auth/sessionRevocation";
import { GUEST_UID_PREFIX } from "@/lib/demo/guest";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";

export const ADOPTED_GUEST_UID_PREFIX = "exguest_";

export function shouldAdoptGuest(
  guest: { id: number; uid?: string | null } | null | undefined,
  targetUserId: number,
): boolean {
  if (!guest || !Number.isFinite(targetUserId)) return false;
  if (!guest.uid?.startsWith(GUEST_UID_PREFIX)) return false;
  return guest.id !== targetUserId;
}

export async function adoptGuestBoards(
  previousSessionToken: string | undefined | null,
  targetUserId: number,
): Promise<number> {
  try {
    const previousSession = verifySession(previousSessionToken ?? undefined);
    if (!previousSession || await isSessionTokenRevoked(previousSessionToken ?? undefined, { failClosed: true })) return 0;

    const [guest, target] = await Promise.all([
      prisma.user.findUnique({
        where: { id: previousSession.id },
        select: { id: true, uid: true },
      }),
      prisma.user.findUnique({
        where: { id: targetUserId },
        select: { accountId: true },
      }),
    ]);
    if (!guest?.uid || !shouldAdoptGuest(guest, targetUserId)) return 0;
    const { id: guestId, uid: guestUid } = guest;
    if (!target?.accountId) return 0;

    const [ownedBoardsResult, membershipsResult, projectsResult] = await Promise.allSettled([
      (async () => prisma.project.count({
        where: { ownerId: targetUserId, status: Status.Normal },
      }))(),
      (async () => prisma.member.count({ where: { userId: targetUserId } }))(),
      (async () => prisma.project.findMany({
        where: { ownerId: guestId, status: Status.Normal },
        select: { id: true },
      }))(),
    ]);
    if (ownedBoardsResult.status === "rejected") throw ownedBoardsResult.reason;
    if (membershipsResult.status === "rejected") throw membershipsResult.reason;
    if (ownedBoardsResult.value > 0 || membershipsResult.value > 0) return 0;
    if (projectsResult.status === "rejected") throw projectsResult.reason;
    const projects = projectsResult.value;
    if (projects.length === 0) return 0;
    const projectIds = projects.map((project) => project.id);

    const accountId = target.accountId;
    const analyticsKeys = await prisma.$transaction(async (tx) => {
      const [teamResult, projectResult] = await Promise.allSettled([
        (async () => tx.team.updateMany({
          where: { googleAccount: { userId: guestId } },
          data: { googleAccountId: accountId },
        }))(),
        (async () => tx.project.updateMany({
          where: { id: { in: projectIds } },
          data: { ownerId: targetUserId, googleAccountId: accountId, seeded: true },
        }))(),
      ]);
      if (teamResult.status === "rejected") throw teamResult.reason;
      if (projectResult.status === "rejected") throw projectResult.reason;

      await tx.member.deleteMany({
        where: { projectId: { in: projectIds }, userId: targetUserId },
      });
      await tx.member.updateMany({
        where: { projectId: { in: projectIds }, userId: guestId },
        data: { userId: targetUserId },
      });
      const [memberTeamResult, assigneesResult, guestResult, ...boardResults] = await Promise.allSettled([
        (async () => tx.member_Team.updateMany({
          where: { userId: guestId },
          data: { userId: targetUserId, googleAccountId: accountId },
        }))(),
        (async () => {
          await tx.assignees.updateMany({
            where: { task: { projectId: { in: projectIds } }, userId: guestId },
            data: { userId: targetUserId },
          });
          await tx.assignees.updateMany({
            where: { task: { projectId: { in: projectIds } }, assignerId: guestId },
            data: { assignerId: targetUserId },
          });
        })(),
        (async () => tx.user.update({
          where: { id: guestId },
          data: { uid: guestUid.replace(GUEST_UID_PREFIX, ADOPTED_GUEST_UID_PREFIX) },
        }))(),
        ...projectIds.map(async (projectId) =>
          enqueueBoardCreated(tx, projectId, "adopted_demo", { userId: targetUserId as UserId })),
      ]);
      if (memberTeamResult.status === "rejected") throw memberTeamResult.reason;
      if (assigneesResult.status === "rejected") throw assigneesResult.reason;
      if (guestResult.status === "rejected") throw guestResult.reason;
      return boardResults.map((result) => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
      });
    });

    for (const key of analyticsKeys) processAnalyticsIntentSoon(key);
    return projectIds.length;
  } catch (error) {
    console.error("Guest board adoption failed (non-fatal):", error);
    return 0;
  }
}
