import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import prisma from "@/lib/prisma";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";

export const GET = sharedSessionRead(async (userId, request) => {
  const teamIds = new URL(request.url).searchParams.getAll("teamId");
  const teamId = teamIds.length === 1 ? teamIds[0] : "";
  if (!teamId) return { status: 400, body: { message: "teamId required" } };

  if (!(await hasTeamMembershipAccess(userId, teamId))) {
    return { status: 403, body: { message: "Team access denied" } };
  }

  const teamRead = prisma.team.findUnique({
    relationLoadStrategy: "join",
    where: { id: teamId },
    select: { googleAccount: { select: { userId: true } } },
  });
  const membersRead = prisma.member_Team.findMany({
    relationLoadStrategy: "join",
    where: { teamId, status: "Accepted" },
    select: { user: true },
  });
  const [team, teamMembers] = await Promise.all([teamRead, membersRead]);
  if (!team) return { status: 404, body: { message: "Team not found" } };

  const owner = await prisma.user.findUnique({
    where: { id: team.googleAccount.userId },
  });
  return { status: 200, body: { owner, members: teamMembers.map(({ user }) => user) } };
});

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
