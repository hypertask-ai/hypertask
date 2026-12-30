import { AgentBoardInviteScopeError, assertAgentBoardInviteScope } from "@/lib/mcp/agents/delegatedAccess";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { LogType, Status, type Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import { enqueueMemberJoined } from "@/lib/telemetry/inviteAnalytics";
import { withTeamSeatBillingLock } from "@/lib/seatBillingLock";
import { mutateAndSyncSeatBilling } from "@/lib/syncSeatBilling";
import { ensureTeamMembership } from "@/lib/teamMembership";
import createLog from "@/utils/controllers/logs/createLog";
import { updateTrial } from "@/utils/controllers/members/updateTrial";

export type AddedProjectMember = {
  id: number | null;
  userId: number;
  displayName: string | null;
  email: string | null;
};

export type AddExistingUserToProjectResult =
  | {
      ok: true;
      outcome: "added" | "already_member";
      member: AddedProjectMember;
    }
  | {
      ok: false;
      status: number;
      message: string;
    };

type JoinMutationResult = {
  memberId: number | null;
  outcome: "added" | "already_member";
  error?: string;
};

export async function addExistingUserToProject(
  projectId: number,
  userId: number,
  inviterUserId: number | null = null,
  actingAgentId?: string | null,
): Promise<AddExistingUserToProjectResult> {
  const userLookup = prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, displayName: true },
  });
  const projectLookup = prisma.project.findFirst({
    relationLoadStrategy: "join",
    where: {
      id: projectId,
      status: "Normal",
    },
    include: {
      team: {
        include: {
          googleAccount: true,
          members: { where: { userId, status: "Accepted" }, select: { id: true }, take: 1 },
        },
      },
    },
  });
  const findExistingMember = async () => prisma.member.findFirst({
    where: { userId, projectId, agentId: null },
    select: { id: true },
  });
  const [userRead, projectRead, memberRead] = await Promise.allSettled([
    userLookup,
    projectLookup,
    findExistingMember(),
  ]);

  if (userRead.status === "rejected") throw userRead.reason;
  const targetUser = userRead.value;
  if (!targetUser) {
    return { ok: false, status: 404, message: "User not found" };
  }

  if (projectRead.status === "rejected") throw projectRead.reason;
  const project = projectRead.value;
  if (!project) {
    return { ok: false, status: 404, message: "Project not found" };
  }

  if (project.ownerId === userId) {
    return {
      ok: true,
      outcome: "already_member",
      member: {
        id: null,
        userId,
        displayName: targetUser.displayName,
        email: targetUser.email,
      },
    };
  }

  if (memberRead.status === "rejected") throw memberRead.reason;
  const existingMember = memberRead.value;
  if (existingMember) {
    await expirePendingInvites(projectId, targetUser.email, inviterUserId, actingAgentId).catch((error) => {
      if (error instanceof AgentBoardInviteScopeError) throw error;
      console.error(
        "[addExistingUserToProject] failed to expire pending invites:",
        error,
      );
    });
    return {
      ok: true,
      outcome: "already_member",
      member: {
        id: existingMember.id,
        userId,
        displayName: targetUser.displayName,
        email: targetUser.email,
      },
    };
  }

  if (!project.teamId || !project.team) {
    return {
      ok: false,
      status: 400,
      message: "Project has no team and cannot accept members",
    };
  }

  const team = project.team;
  const teamId = project.teamId;
  const ownsTheTeam = team.googleAccount.userId === userId;

  const memberTeamCheck = Array.isArray(team.members)
    ? team.members[0] ?? null
    : await prisma.member_Team.findFirst({ where: { userId, teamId, status: "Accepted" } });

  const needsNewTeamSeat =
    Boolean(team.stripe_customer_id) && !memberTeamCheck && !ownsTheTeam;

  if (needsNewTeamSeat) {
    const { value } = await mutateAndSyncSeatBilling<JoinMutationResult>(
      teamId,
      async (assertHeld) => {
        assertHeld();
        try {
          const joined = await prisma.$transaction(async (tx) => {
            await assertAgentBoardInviteScope(tx.member, projectId as ProjectId, inviterUserId! as UserId, actingAgentId as AgentId | null | undefined);
            assertHeld();
            const { member: memberTeam, created } = await ensureTeamMembership(
              {
                teamId,
                userId,
                googleAccountId: team.googleAccountId,
              } as Parameters<typeof ensureTeamMembership>[0],
              tx.member_Team as unknown as Parameters<
                typeof ensureTeamMembership
              >[1],
            );

            assertHeld();
            const [acceptedTeamMemberResult, alreadyMemberResult] = await readJoinState(tx, { projectId, userId, teamId });
            if (acceptedTeamMemberResult.status === "rejected") throw acceptedTeamMemberResult.reason;
            const acceptedTeamMember = acceptedTeamMemberResult.value;
            if (acceptedTeamMember?.status !== "Accepted") {
              throw new Error("team_membership_not_accepted");
            }

            if (alreadyMemberResult.status === "rejected") throw alreadyMemberResult.reason;
            const alreadyMember = alreadyMemberResult.value;
            if (alreadyMember) {
              return {
                memberId: alreadyMember.id,
                outcome: "already_member" as const,
                created: false,
              };
            }

            assertHeld();
            const member = await tx.member.create({
              data: { userId, projectId },
              select: { id: true },
            });

            if (created) assertHeld();
            const [teamUpdateResult, analyticsResult] = await Promise.allSettled([
              created
                ? (async () => tx.team.update({
                    where: { id: teamId },
                    data: { totalSeats: { increment: 1 } },
                  }))()
                : Promise.resolve(null),
              (async () => enqueueMemberJoined(tx, member.id, userId as UserId, projectId as ProjectId, null, inviterUserId))(),
            ]);
            if (teamUpdateResult.status === "rejected") throw teamUpdateResult.reason;
            const updatedTeam = teamUpdateResult.value;
            if (created && updatedTeam) {
              createLog({
                log: `${memberTeam?.user.displayName} joined Team "${team.title}"`,
                type: LogType.Team,
                status: Status.Normal,
                LoggedById: userId,
              });
              createLog({
                log: `Team "${updatedTeam.title}" has now ${updatedTeam.totalSeats} active team members `,
                type: LogType.Team,
                status: Status.Normal,
                LoggedById: userId,
              });
            }

            if (analyticsResult.status === "rejected") throw analyticsResult.reason;
            return {
              analyticsKey: analyticsResult.value,
              memberId: member.id,
              outcome: "added" as const,
              created,
            };
          }, actingAgentId ? { isolationLevel: "Serializable" } : undefined);

          if (joined.analyticsKey) processAnalyticsIntentSoon(joined.analyticsKey);
          return {
            value: {
              memberId: joined.memberId,
              outcome: joined.outcome,
            } satisfies JoinMutationResult,
            sync: joined.created,
          };
        } catch (error) {
          if (error instanceof AgentBoardInviteScopeError) throw error;
          console.error(
            "[addExistingUserToProject] transactional join failed:",
            error,
          );
          return {
            value: {
              memberId: null,
              outcome: "added",
              error:
                "Team membership could not be completed for this project. No board member was created.",
            } satisfies JoinMutationResult,
            sync: false,
          };
        }
      },
    );

    if (value.error || value.memberId == null) {
      return {
        ok: false,
        status: 400,
        message:
          value.error ??
          "Team membership could not be completed for this project. No board member was created.",
      };
    }

    await expirePendingInvites(projectId, targetUser.email, inviterUserId, actingAgentId).catch((error) => {
      if (error instanceof AgentBoardInviteScopeError) throw error;
      console.error(
        "[addExistingUserToProject] failed to expire pending invites:",
        error,
      );
    });
    if (value.outcome === "added") {
      await updateTrial(userId).catch((error) => {
        console.error(
          "[addExistingUserToProject] failed to update trial after join:",
          error,
        );
      });
    }
    return {
      ok: true,
      outcome: value.outcome,
      member: {
        id: value.memberId,
        userId,
        displayName: targetUser.displayName,
        email: targetUser.email,
      },
    };
  }

  if (!memberTeamCheck && !ownsTheTeam) {
    return {
      ok: false,
      status: 400,
      message:
        "Could not add user to project. Team seat billing blocked the join or the team cannot accept members.",
    };
  }

  let join: JoinMutationResult = {
    memberId: null,
    outcome: "added",
    error: "Team membership could not be completed for this project. No board member was created.",
  };

  await withTeamSeatBillingLock(teamId, async (assertHeld) => {
    const joined = await prisma.$transaction(async (tx) => {
      await assertAgentBoardInviteScope(tx.member, projectId as ProjectId, inviterUserId! as UserId, actingAgentId as AgentId | null | undefined);
      const result = await ensureProjectMemberRow(tx, {
        assertHeld,
        projectId,
        userId,
        ownsTheTeam,
        teamId,
      });
      const analyticsKey = result.outcome === "added" && result.memberId !== null
        ? await enqueueMemberJoined(tx, result.memberId, userId as UserId, projectId as ProjectId, null, inviterUserId) : null;
      return { result, analyticsKey };
    }, actingAgentId ? { isolationLevel: "Serializable" } : undefined);
    join = joined.result;
    if (joined.analyticsKey) processAnalyticsIntentSoon(joined.analyticsKey);
  });

  if (join.memberId == null) {
    return {
      ok: false,
      status: 400,
      message:
        join.error ??
        "Team membership could not be completed for this project. No board member was created.",
    };
  }

  await expirePendingInvites(projectId, targetUser.email, inviterUserId, actingAgentId).catch((error) => {
    if (error instanceof AgentBoardInviteScopeError) throw error;
    console.error(
      "[addExistingUserToProject] failed to expire pending invites:",
      error,
    );
  });
  if (join.outcome === "added") {
    await updateTrial(userId).catch((error) => {
      console.error(
        "[addExistingUserToProject] failed to update trial after join:",
        error,
      );
    });
  }
  return {
    ok: true,
    outcome: join.outcome,
    member: {
      id: join.memberId,
      userId,
      displayName: targetUser.displayName,
      email: targetUser.email,
    },
  };
}

async function readJoinState(
  db: Prisma.TransactionClient,
  { projectId, userId, teamId }: { projectId: number; userId: number; teamId: string },
) {
  return Promise.allSettled([
    (async () => db.member_Team.findUnique({
      where: { userId_teamId: { userId, teamId } },
      select: { status: true },
    }))(),
    (async () => db.member.findFirst({
      where: { projectId, userId, agentId: null },
      select: { id: true },
    }))(),
  ]);
}

async function ensureProjectMemberRow(db: Prisma.TransactionClient, input: {
  assertHeld: () => void;
  projectId: number;
  userId: number;
  ownsTheTeam: boolean;
  teamId: string;
}): Promise<JoinMutationResult> {
  const { assertHeld, projectId, userId, ownsTheTeam, teamId } = input;
  assertHeld();
  const [acceptedTeamMemberResult, alreadyMemberResult] = await readJoinState(db, { projectId, userId, teamId });
  if (acceptedTeamMemberResult.status === "rejected") throw acceptedTeamMemberResult.reason;
  const acceptedTeamMember = acceptedTeamMemberResult.value;
  assertHeld();
  if (acceptedTeamMember?.status !== "Accepted" && !ownsTheTeam) {
    return {
      memberId: null,
      outcome: "added",
      error:
        "Team membership could not be completed for this project. No board member was created.",
    };
  }

  if (alreadyMemberResult.status === "rejected") throw alreadyMemberResult.reason;
  const alreadyMember = alreadyMemberResult.value;
  if (alreadyMember) {
    return { memberId: alreadyMember.id, outcome: "already_member" };
  }

  assertHeld();
  const member = await db.member.create({
    data: {
      userId,
      projectId,
    },
    select: { id: true },
  });
  return { memberId: member.id, outcome: "added" };
}

async function expirePendingInvites(
  projectId: number,
  email: string | null,
  inviterUserId: number | null,
  actingAgentId?: string | null,
): Promise<void> {
  if (!email) return;
  const expire = (database: Pick<Prisma.TransactionClient, "invite">) => database.invite.updateMany({
    where: {
      projectId,
      expired: false,
      emails: { has: email },
    },
    data: { expired: true },
  });
  if (actingAgentId) {
    await prisma.$transaction(async (tx) => {
      await assertAgentBoardInviteScope(tx.member, projectId as ProjectId, inviterUserId! as UserId, actingAgentId as AgentId | null | undefined);
      await expire(tx);
    }, { isolationLevel: "Serializable" });
  } else {
    await expire(prisma);
  }
}
