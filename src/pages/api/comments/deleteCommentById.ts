import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { deleteCommentService } from "@/utils/controllers/comments/deleteCommentService";
import { RefusalError } from "@/lib/api/refusalError";
import { HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, isFeatureEnabled } from "@/lib/flags";
import prisma from "@/lib/prisma";
import { broadcastTaskComment } from "@/lib/realtime/server";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  if (req.method === "POST") {
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = session.userId;
    const { id } = req.body;
    if (!id) {
      return res.status(400).json({ message: "Missing Required Data" });
    }

    try {
      const comment = await prisma.comment.findFirst({
        where: { id, task: { project: projectContentAccessWhere(userId) } },
        select: { id: true, taskId: true },
      });
      if (!comment) return res.status(404).json({ message: "Comment not found" });

      await deleteCommentService({
        commentId: comment.id,
        actor: { userId },
      });

      void broadcastTaskComment(comment?.taskId, { originUserId: userId });

      return res.status(200).json({ message: "Comment deleted" });
    } catch (error) {
      if (error instanceof RefusalError) {
        if (await isFeatureEnabled(HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG, userId)) {
          return res.status(error.refusal.status).json({ message: error.message });
        }
        return res.status(404).json({ message: "You can't delete this comment" });
      }
      console.error("Error:", error);
      return res.status(500).json({ message: "Internal server error" });
    }
  } else {
    res.status(405).json({ message: "Method not allowed" });
  }
};

export default handler;
