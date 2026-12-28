import type { TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";

import { isGuestUser } from "./guest";

export async function isGuestRequest(req: {
  cookies: Partial<Record<string, string>>;
}): Promise<boolean> {
  const session = verifySession(req.cookies[SESSION_COOKIE]);
  if (!session) return false;

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { uid: true },
  });
  return isGuestUser(user);
}

export const GUEST_FORBIDDEN_MESSAGE =
  "Not available on demo boards. Sign up to unlock this.";

export async function isGuestUserId(userId: UserId): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { uid: true },
  });
  return isGuestUser(user);
}

export async function resolveGuestSession(
  sessionToken: string | undefined | null,
): Promise<{ userId: UserId; teamId: TeamId | null } | null> {
  const session = verifySession(sessionToken ?? undefined);
  if (!session) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { uid: true, accountId: true },
  });
  if (!isGuestUser(user)) return null;

  let teamId: TeamId | null = null;
  if (user?.accountId) {
    const team = await prisma.team.findFirst({
      where: { googleAccountId: user.accountId },
      select: { id: true },
    });
    teamId = team?.id as TeamId | undefined ?? null;
  }
  return { userId: session.id as UserId, teamId };
}
