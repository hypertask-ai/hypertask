import prisma from "@/lib/prisma";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9064_LATEST_UPDATES_WEEK_FLAG } from "@/lib/flags/definitions/htpr-9064-latest-updates-week";
import { LATEST_UPDATES_REACH_DAYS } from "@/lib/rocketDigest/panel";

const ANNOUNCEMENT_LIMIT = 15;
const REACH_MS = LATEST_UPDATES_REACH_DAYS * 24 * 60 * 60 * 1000;

export const getUserAnnouncements = async (
  userId: number,
  { now = new Date() }: { now?: Date } = {},
) => {
  const [weekOfUpdates, user] = await Promise.all([
    isFeatureEnabled(HTPR_9064_LATEST_UPDATES_WEEK_FLAG, userId)
      .then(Boolean)
      .catch(() => false),
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    }),
  ]);
  if (!user) return null;

  const since = new Date(now.getTime() - REACH_MS);
  const readUserAnnouncements = () =>
    prisma.userAnnouncement.findMany({
      where: {
        userId,
        ...(weekOfUpdates ? { announcement: { createdAt: { gte: since } } } : {}),
      },
      relationLoadStrategy: "join",
      include: { announcement: true },
      orderBy: { announcement: { createdAt: "desc" } },
      ...(weekOfUpdates ? {} : { take: ANNOUNCEMENT_LIMIT }),
    });
  const [missing, existing] = await Promise.all([
    prisma.announcments.findMany({
      where: {
        isActive: true,
        ...(weekOfUpdates ? { createdAt: { gte: since } } : {}),
        userAnnouncements: { none: { userId } },
      },
      orderBy: { createdAt: "desc" },
      ...(weekOfUpdates ? {} : { take: ANNOUNCEMENT_LIMIT }),
      select: { id: true },
    }),
    readUserAnnouncements(),
  ]);
  if (!missing.length) return existing;

  await prisma.userAnnouncement.createMany({
    data: missing.map((announcement) => ({
      userId,
      announcementId: announcement.id,
    })),
    skipDuplicates: true,
  });

  return readUserAnnouncements();
};
