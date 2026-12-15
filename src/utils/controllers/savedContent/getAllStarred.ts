import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  commentOnSavedTask,
  fetchProjectIds,
  includeSavedContentComment,
} from "./helper";

export const getAllStarred = async (userId: number) => {
  try {
    const starredTasksPromise = prisma.savedContent.findMany({
      where: {
        userId,
        commentId: null,
        task: { status: { not: "Deleted" }, project: projectContentAccessWhere(userId) },
        type: "Private",
      },
      include: {
        task: includeSavedContentComment(userId, false),
      },
      orderBy: {
        task: {
          updatedAt: "desc",
        },
      },
      relationLoadStrategy: "join",
    });

    const projectIdsPromise = fetchProjectIds(userId);
    const [starredTasks, projectIds] = await Promise.all([
      starredTasksPromise,
      projectIdsPromise,
    ]);

    if (projectIds.length === 0) {
      return {
        status: 200,
        json: {
          pinnedComments: [],
          starredTasks,
        },
      };
    }

    const pinnedComments = await prisma.savedContent.findMany({
      where: {
        userId,
        agentId: null,
        commentId: { not: null },
        projectId: { in: projectIds },
        task: { project: projectContentAccessWhere(userId) },
        type: "Private",
      },
      include: {
        task: includeSavedContentComment(userId),
        comment: {
          include: {
            creator: true,
          },
        },
      },
      orderBy: {
        task: {
          updatedAt: "desc",
        },
      },
      relationLoadStrategy: "join",
    });

    return {
      status: 200,
      json: {
        pinnedComments: commentOnSavedTask(pinnedComments),
        starredTasks,
      },
    };
  } catch (error) {
    console.log("🚀 ~ getAllStarred ~ error:", error);
    return {
      status: 500,
      json: {},
    };
  }
};
