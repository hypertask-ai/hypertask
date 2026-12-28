import { liveTaskWhere } from "@/lib/db/liveTaskWhere";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11146_HIDE_TRASHED_NESTED_FLAG } from "@/lib/flags/keys";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  commentOnSavedTask,
  fetchProjectIds,
  includeSavedContentComment,
} from "./helper";

export const getAllPinned = async (userId: number) => {
  try {
    const [projectIds, hideTrashed] = await Promise.all([
      fetchProjectIds(userId),
      isFeatureEnabled(HTPR_11146_HIDE_TRASHED_NESTED_FLAG, userId),
    ]);

    if (projectIds.length === 0) {
      return {
        status: 200,
        json: {
          personalPins: [],
          teamPins: [],
        },
      };
    }

    const personalPinsPromise = prisma.savedContent.findMany({
      where: {
        userId,
        commentId: { not: null },
        projectId: { in: projectIds },
        task: { project: projectContentAccessWhere(userId), ...(hideTrashed ? liveTaskWhere() : {}) },
        type: "Public",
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

    const teamPinsPromise = prisma.savedContent.findMany({
      where: {
        userId: { not: userId },
        commentId: { not: null },
        projectId: { in: projectIds },
        task: { project: projectContentAccessWhere(userId), ...(hideTrashed ? liveTaskWhere() : {}) },
        type: "Public",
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

    const [personalPins, teamPins] = await Promise.all([
      personalPinsPromise,
      teamPinsPromise,
    ]);

    return {
      status: 200,
      json: {
        personalPins: commentOnSavedTask(personalPins),
        teamPins: commentOnSavedTask(teamPins),
      },
    };
  } catch (error) {
    console.log("🚀 ~ getAllPinned ~ error:", error);
    return {
      status: 500,
      json: {},
    };
  }
};
