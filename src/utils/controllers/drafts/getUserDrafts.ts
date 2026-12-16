import prisma from "@/lib/prisma";
import { getInboxAccessibleProjectIds } from "@/utils/controllers/notifications/getAccessibleProjectIds";

export default async function getUserDrafts(userId: number) {
  const [drafts, projectIds] = await Promise.all([prisma.drafts.findMany({
    relationLoadStrategy: "join",
    where: { userId, type: "Comment", content: { notIn: ["", "<p></p>"] } },
    orderBy: { updatedAt: "desc" },
    include: {
      task: {
        select: {
          id: true, title: true, projectId: true, uniqueIndex: true,
          ticketNumber: true, status: true, section: true,
          project: { select: { id: true, title: true, name: true } },
        },
      },
    },
  }), getInboxAccessibleProjectIds(userId)]);
  const accessible = new Set(projectIds);
  return drafts.filter((draft) => draft.task.status === "Normal" && accessible.has(draft.task.projectId));
}
