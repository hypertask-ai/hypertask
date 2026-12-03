import prisma from "@/lib/prisma";

export const teamOwnerSelect = {
  googleAccountId: true,
  googleAccount: { select: { userId: true } },
} as const;

type TeamOwnerRow = {
  googleAccountId: string;
  googleAccount: { userId: number };
};

export function isTeamOwner(
  team: TeamOwnerRow,
  userId: number,
  accountId: string | null | undefined,
): boolean {
  return (
    team.googleAccount.userId === userId ||
    Boolean(accountId && accountId === team.googleAccountId)
  );
}

export async function teamOwnerName(ownerUserId: number): Promise<string | null> {
  const owner = await prisma.user.findUnique({
    where: { id: ownerUserId },
    select: { displayName: true, email: true },
  });
  return owner?.displayName?.trim() || owner?.email || null;
}

export async function assertUserCanManageTeamByok(
  userId: number,
  accountId: string | null | undefined,
  teamId: string
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, ...teamOwnerSelect },
  });

  if (!team) {
    return { ok: false, status: 404, message: "Team not found" };
  }

  if (isTeamOwner(team, userId, accountId)) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 403,
    message: "Only the team owner can manage API keys",
  };
}
