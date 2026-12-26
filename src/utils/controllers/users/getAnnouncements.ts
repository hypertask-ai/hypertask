import prisma from "@/lib/prisma";
import { LATEST_UPDATES_REACH_DAYS } from "@/lib/rocketDigest/panel";

const REACH_MS = LATEST_UPDATES_REACH_DAYS * 24 * 60 * 60 * 1000;

export const getUserAnnouncements = async (
  userId: number,
  { now = new Date() }: { now?: Date } = {},
) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) return null;

  const since = new Date(now.getTime() - REACH_MS);
  const readUserAnnouncements = () =>
    prisma.userAnnouncement.findMany({
      where: {
        userId,
        announcement: { createdAt: { gte: since } },
      },
      relationLoadStrategy: "join",
      include: { announcement: true },
      orderBy: { announcement: { createdAt: "desc" } },
    });
  const [missing, existing] = await Promise.all([
    prisma.announcments.findMany({
      where: {
        isActive: true,
        createdAt: { gte: since },
        userAnnouncements: { none: { userId } },
      },
      orderBy: { createdAt: "desc" },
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
