import { liveTaskWhere } from "@/lib/db/liveTaskWhere";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11146_HIDE_TRASHED_NESTED_FLAG } from "@/lib/flags/keys";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

const commentsGetCount = async (userId: number) => {
    try {
        const hideTrashed = await isFeatureEnabled(HTPR_11146_HIDE_TRASHED_NESTED_FLAG, userId);
        const commentCount = await prisma.comment.count({
            where: {
                NOT: { creatorId: userId },
                task: { project: projectContentAccessWhere(userId), ...(hideTrashed ? liveTaskWhere() : {}) },
            },
        });
        return { status: 200, json: commentCount };
    } catch (error) {
        return { status: 500, json: { message: "Internal server error" } };
    }
};

export default commentsGetCount;
