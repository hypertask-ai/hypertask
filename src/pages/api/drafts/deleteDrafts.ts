import deleteDrafts from "@/utils/controllers/drafts/deleteDrafts";
import { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11138_DELETE_DRAFTS_GUARD_FLAG } from "@/lib/flags/definitions/htpr-11138-delete-drafts-guard";

const deleteDraftsBodySchema = z.object({
  taskId: z.number().int().positive(),
  draftType: z.enum(["Description", "Comment"]),
});

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method === "POST") {
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = session.userId;
    const body = (await isFeatureEnabled(HTPR_11138_DELETE_DRAFTS_GUARD_FLAG, userId))
      ? deleteDraftsBodySchema.safeParse(req.body)
      : { success: true as const, data: req.body };
    if (!body.success) {
      return res.status(400).json({ message: "A valid taskId and draftType are required" });
    }
    const { taskId, draftType } = body.data;
    try {
      const response = await deleteDrafts(taskId, userId, draftType);
      return res.status(response.status).json(response.json);
    } catch (error) {
      console.error("[drafts/deleteDrafts] request failed");
      return res.status(500).json({ error: "Failed to add new section" });
    }
  } else {
    return res.status(405).json({ error: "Method not allowed" });
  }
}
