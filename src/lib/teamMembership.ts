import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import type { UserId, TeamId } from "@/lib/ids";

type TeamMemberWithUser = Prisma.Member_TeamGetPayload<{
  include: { user: true };
}>;

export type TeamMembershipStore = {
  createMany: (args: unknown) => Promise<{ count: number }>;
  updateMany: (args: unknown) => Promise<{ count: number }>;
  findUnique: (args: unknown) => Promise<TeamMemberWithUser | null>;
};

export type EnsureTeamMembershipResult = {
  created: boolean;
  member: TeamMemberWithUser;
};

const membershipWhere = (userId: UserId | number, teamId: TeamId | string) => ({
  userId_teamId: { userId, teamId },
});

export async function ensureTeamMembership(
  input: { googleAccountId: string; teamId: TeamId | string; userId: UserId | number },
  store: TeamMembershipStore = prisma.member_Team as unknown as TeamMembershipStore,
): Promise<EnsureTeamMembershipResult> {
  const inserted = await store.createMany({
    data: [input],
    skipDuplicates: true,
  });
  if (inserted.count === 1) {
    const member = await store.findUnique({
      where: membershipWhere(input.userId, input.teamId),
      include: { user: true },
      relationLoadStrategy: "join",
    });
    if (!member) throw new Error("team_membership_missing");
    return { created: true, member };
  }
  const promoted = await store.updateMany({
    where: {
      userId: input.userId,
      teamId: input.teamId,
      status: "Invited",
    },
    data: { status: "Accepted", acceptedAt: new Date() },
  });
  const member = await store.findUnique({
    where: membershipWhere(input.userId, input.teamId),
    include: { user: true },
    relationLoadStrategy: "join",
  });
  if (!member) throw new Error("team_membership_missing");
  return { created: promoted.count === 1, member };
}
