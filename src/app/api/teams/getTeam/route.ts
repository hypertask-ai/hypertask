import { z } from "zod";
import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import prisma from "@/lib/prisma";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";

export const runtime = "nodejs";

const teamIdParams = z.tuple([z.string().min(1)]);

export const GET = sharedSessionRead(async (userId, request) => {
  const params = teamIdParams.safeParse(new URL(request.url).searchParams.getAll("teamId"));
  if (!params.success) return { status: 400, body: { message: "teamId required" } };
  const [teamId] = params.data;
  const [hasAccess, team] = await Promise.all([
    hasTeamMembershipAccess(userId, teamId),
    prisma.team.findUnique({
      relationLoadStrategy: "join",
      where: { id: teamId },
      include: {
        googleAccount: true,
        subscriptionPlan: {
          where: { subscriptionStatus: { not: "Expired" } },
        },
      },
    }),
  ]);
  if (!hasAccess) return { status: 403, body: { message: "Team access denied" } };
  if (!team) return { status: 404, body: { message: "Team not found" } };
  return { status: 200, body: team };
});

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};
