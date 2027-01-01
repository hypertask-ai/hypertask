import type { UserId, TeamId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";

import { decryptSecret } from "@/lib/crypto/byokCipher";
import prisma from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import { callSlackApi } from "@/lib/slack/api";

type SlackUserInfo = {
  is_email_confirmed?: boolean;
  is_bot?: boolean;
  deleted?: boolean;
  profile?: { email?: string };
};

type SlackUserInfoResponse = {
  error?: string;
  ok: boolean;
  user?: SlackUserInfo;
};

export type SlackTeamMember = {
  email: string;
  id: number;
  verified: boolean;
};

const linkedUserSelect = {
  id: true,
  displayName: true,
  email: true,
  photoURL: true,
} satisfies Prisma.UserSelect;

export type LinkedSlackUser = Prisma.UserGetPayload<{
  select: typeof linkedUserSelect;
}>;

export type SlackActor = {
  botToken: string;
  installId: string;
  slackTeamId: string;
  slackUserId: string;
  teamAiProviderSettings: unknown;
  teamId: TeamId;
  user: LinkedSlackUser;
};

export function selectConfirmedUniqueTeamMember(
  slackUser: SlackUserInfo | null | undefined,
  teamMembers: SlackTeamMember[],
): SlackTeamMember | null {
  if (slackUser?.is_email_confirmed !== true) return null;
  const slackEmail = slackUser.profile?.email?.trim().toLowerCase();
  if (!slackEmail) return null;
  const matches = teamMembers.filter(
    (member) =>
      member.verified && member.email.trim().toLowerCase() === slackEmail,
  );
  return matches.length === 1 ? matches[0] : null;
}

export async function isSlackInstallTeamMember(
  installId: string,
  userId: UserId,
): Promise<boolean> {
  const install = await prisma.slackInstall.findFirst({
    where: {
      id: installId,
      team: {
        OR: [
          { googleAccount: { is: { userId } } },
          { members: { some: { userId, status: "Accepted" } } },
        ],
      },
    },
    select: { id: true },
  });
  return Boolean(install);
}

export async function resolveSlackActor(
  slackTeamId: string,
  slackUserId: string,
): Promise<SlackActor | null> {
  const install = await prisma.slackInstall.findUnique({
    relationLoadStrategy: "join",
    where: { slackTeamId },
    select: {
      encryptedBotToken: true,
      id: true,
      slackTeamId: true,
      teamId: true,
      team: { select: { aiProviderSettings: true } },
      userLinks: {
        where: { slackUserId },
        select: { user: { select: linkedUserSelect } },
        take: 1,
      },
    },
  });
  if (!install) return null;

  const botToken = decryptSecret(install.encryptedBotToken);
  let user: LinkedSlackUser | null = install.userLinks[0]?.user ?? null;
  if (await getSlackAutoLinkDisabledUserId(install.id, slackUserId)) return null;
  if (user && !(await isSlackInstallTeamMember(install.id, user.id as UserId))) {
    await prisma.slackUserLink.deleteMany({
      where: { installId: install.id, slackUserId },
    });
    user = null;
  }

  if (!user) {
    const [slackResult, teamMembers] = await Promise.all([
      callSlackApi<SlackUserInfoResponse>("users.info", botToken, {
        user: slackUserId,
      }).catch((error: unknown) => {
        console.warn("[slackUserLink] Could not load the Slack user", error instanceof Error ? error.name : "unknown");
        return null;
      }),
      listSlackInstallTeamMembers(install.teamId as TeamId),
    ]);
    const match = selectConfirmedUniqueTeamMember(slackResult?.user, teamMembers);
    if (match) {
      if (slackResult?.user?.is_bot || slackResult?.user?.deleted) return null;
      try {
        const link = await prisma.slackUserLink.create({
          relationLoadStrategy: "join",
          data: {
            installId: install.id,
            slackUserId,
            userId: match.id,
          },
          select: { user: { select: linkedUserSelect } },
        });
        user = link.user;
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const concurrentLink = await prisma.slackUserLink.findUnique({
          relationLoadStrategy: "join",
          where: {
            installId_slackUserId: { installId: install.id, slackUserId },
          },
          select: { user: { select: linkedUserSelect } },
        });
        user = concurrentLink?.user ?? null;
      }
    }
  }

  if (user && !(await isSlackInstallTeamMember(install.id, user.id as UserId))) {
    return null;
  }
  return user
    ? {
        botToken,
        installId: install.id,
        slackTeamId: install.slackTeamId,
        slackUserId,
        teamAiProviderSettings: install.team.aiProviderSettings,
        teamId: install.teamId as TeamId,
        user,
      }
    : null;
}

function slackAutoLinkDisabledKey(installId: string, slackUserId: string): string {
  return `slack:disconnected:${installId}:${slackUserId}`;
}

export async function getSlackAutoLinkDisabledUserId(
  installId: string,
  slackUserId: string,
): Promise<number | null> {
  const redis = await getRedis();
  const userId = Number(await redis.get(slackAutoLinkDisabledKey(installId, slackUserId)));
  return Number.isSafeInteger(userId) && userId > 0 ? userId : null;
}

export async function setSlackAutoLinkDisabled(
  installId: string,
  slackUserId: string,
  userId: UserId | null,
): Promise<void> {
  const redis = await getRedis();
  const key = slackAutoLinkDisabledKey(installId, slackUserId);
  if (userId !== null) await redis.set(key, String(userId));
  else await redis.del(key);
}

async function listSlackInstallTeamMembers(
  teamId: TeamId,
): Promise<SlackTeamMember[]> {
  const team = await prisma.team.findUnique({
    relationLoadStrategy: "join",
    where: { id: teamId },
    select: {
      googleAccount: { select: { userId: true } },
      members: {
        where: { status: "Accepted" },
        select: {
          user: {
            select: {
              id: true,
              email: true,
              emailVerified: true,
              UserSetting: { select: { isVerified: true } },
            },
          },
        },
      },
    },
  });
  if (!team) return [];

  const owner = await prisma.user.findUnique({
    relationLoadStrategy: "join",
    where: { id: team.googleAccount.userId },
    select: {
      id: true,
      email: true,
      emailVerified: true,
      UserSetting: { select: { isVerified: true } },
    },
  });
  return [
    ...new Map(
      [owner, ...team.members.map((member) => member.user)]
        .filter((member): member is NonNullable<typeof member> => Boolean(member))
        .map((member) => [
          member.id,
          {
            email: member.email,
            id: member.id,
            verified:
              member.emailVerified || member.UserSetting?.isVerified === true,
          },
        ]),
    ).values(),
  ];
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && "code" in error && error.code === "P2002",
  );
}
