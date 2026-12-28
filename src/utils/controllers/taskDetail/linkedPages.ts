import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";

export async function linkedPages(task: Prisma.TaskWhereInput, userId: number) {
  try {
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
  } catch (error) {
    console.warn("[Linked pages] The ticket opens without its pages", error);
  }
  return undefined;
}
