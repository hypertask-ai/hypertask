import prisma from "@/lib/prisma";

export const getUserAnnouncements = async (userId: number) => {
  const [user, missing] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    }),
    prisma.announcments.findMany({
      where: {
        isActive: true,
        userAnnouncements: { none: { userId } },
      },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true },
    }),
  ]);
  if (!user) return null;

  if (missing.length) {
    await prisma.userAnnouncement.createMany({
      data: missing.map((announcement) => ({
        userId,
        announcementId: announcement.id,
      })),
      skipDuplicates: true,
    });
  }

  return prisma.userAnnouncement.findMany({
    where: { userId },
    relationLoadStrategy: "join",
    include: { announcement: true },
    orderBy: { announcement: { createdAt: "desc" } },
    take: 15,
  });
};
