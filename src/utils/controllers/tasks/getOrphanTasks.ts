import { liveTaskWhere } from "@/lib/db/liveTaskWhere";
import prisma from "@/lib/prisma";
import { stripForeignTaskRelations } from "@/lib/tasks/sameBoardRelations";

const SearchForOrphanTasks = async (
  projectId: number,
  currentTaskId: number,
  searchQuery: string
) => {
  const take = 10;
  const baseWhereCondition = {
    id: {
      not: currentTaskId,
    },
    projectId: projectId,
    deletedAt: null,
    parentTask: null,
  };
  const select = {
    id: true,
    projectId: true,
    title: true,
    uniqueIndex: true,
    description: true,
    user: { select: { id: true, displayName: true, photoURL: true, email: true } },
    archivedAt: true,
    ticketNumber: true,
    createdAt: true,
    status: true,
    updatedAt: true,
    subTasks: { where: liveTaskWhere() },
  };
  const orphans = searchQuery
    ? await prisma.task.findMany({
        take,
        where: {
          ...baseWhereCondition,
          OR: [
            {
              title: {
                contains: searchQuery,
                mode: "insensitive",
              },
            },
            {
              ticketNumber: {
                contains: searchQuery,
                mode: "insensitive",
              },
            },
          ],
        },
        select,
        orderBy: {
          createdAt: "desc",
        },
        relationLoadStrategy: "join",
      })
    : await prisma.task.findMany({
        take,
        where: {
          ...baseWhereCondition,
        },
        select,
        orderBy: {
          createdAt: "desc",
        },
        relationLoadStrategy: "join",
      });

  return {
    status: 200,
    json: orphans.map(stripForeignTaskRelations),
  };
};

export default SearchForOrphanTasks;
