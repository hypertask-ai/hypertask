import type { Prisma } from "@prisma/client";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10932_PAGES_WITH_TICKET_FLAG } from "@/lib/flags/definitions/htpr-10932-pages-with-ticket";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export async function linkedPages(task: Prisma.TaskWhereInput, userId: number) {
  try {
    if (await isFeatureEnabled(HTPR_10932_PAGES_WITH_TICKET_FLAG, userId)) {
      return await prisma.pageTaskLink.findMany({
        relationLoadStrategy: "join",
        where: {
          removedAt: null,
          task,
          page: { archived: false, project: { status: "Normal", ...getProjectWhere(userId, null) } },
        },
        select: { page: { select: { id: true, publicId: true, title: true, updatedAt: true } } },
        orderBy: { page: { updatedAt: "desc" } },
      });
    }
  } catch (error) {
    console.warn("[Linked pages] The ticket opens without its pages", error);
  }
  return undefined;
}
