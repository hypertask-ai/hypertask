import { NextResponse } from "next/server";
import { z } from "zod";
import { AgentWritingError, agentWritingDetails } from "@/lib/agents/writing";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { broadcastTaskComment } from "@/lib/realtime/server";
import { TaskAttachmentLinkError } from "@/lib/storage/linkTaskAttachment";
import { updateCommentService } from "@/utils/controllers/comments/updateCommentService";

export const runtime = "nodejs";

const INVALID_ATTACHMENTS = "Invalid attachments";
const required = z.unknown().refine(Boolean, "Missing Required Data");
const attachmentSchema = z.object({
  fileType: z.string(INVALID_ATTACHMENTS),
  fileSource: z.string(INVALID_ATTACHMENTS),
  fileName: z.string(INVALID_ATTACHMENTS),
  fileSize: z.string(INVALID_ATTACHMENTS).nullish(),
}, INVALID_ATTACHMENTS);
const bodySchema = z.object({
  text: required,
  creatorId: required,
  taskId: required,
  commentId: required,
  replaceAttachments: z.boolean("Invalid attachment replacement flag").optional(),
  attachments: z.array(attachmentSchema, INVALID_ATTACHMENTS).optional(),
  inline_images: z.unknown().optional(),
}, "Invalid request body").refine(
  ({ replaceAttachments, attachments }) => !(replaceAttachments === true && attachments === undefined),
  "Attachments are required when replacing attachments",
);
const editSchema = z.object({ commentId: z.number().int(), text: z.string() });

const handler: TaskWriteRoute = async (req, authenticated) => {
  const session = authenticated ?? (await getSessionUser(req.headers));
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const userId = session.userId;
  const parsed = bodySchema.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ message: parsed.error.issues[0].message }, { status: 400 });
  const { creatorId, attachments, replaceAttachments, inline_images: inlineImages } = parsed.data;
  if (creatorId !== userId) return NextResponse.json({ message: "Not the comment owner" }, { status: 403 });

  try {
    const { commentId, text } = editSchema.parse(parsed.data);
    const toUpdate = await updateCommentService({
      commentId,
      text: session.agentId ? await inlineAgentImagesForUser(text, userId, {
        inlineImages: inlineImages === false ? false : undefined,
        attachments: attachments?.map((file) => ({ url: file.fileSource, mimeType: file.fileType, fileName: file.fileName })),
      }) : text,
      userId,
      agentId: session.agentId,
      teamScope: session.teamScope,
      attachments,
      replaceAttachments,
    });

    void broadcastTaskComment(toUpdate.taskId, { originUserId: userId }).catch(
      (broadcastError) => console.warn("Comment update broadcast failed", broadcastError),
    );

    return NextResponse.json(toUpdate);
  } catch (error) {
    if (error instanceof AgentWritingError) {
      return NextResponse.json({ message: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 });
    }
    if (isPlanLimitReachedError(error)) {
      const response = planLimitResponse(error);
      return NextResponse.json(response.body, { status: response.status });
    }
    if (error instanceof TaskAttachmentLinkError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Error:", error);
    if (error instanceof Error && error.message === "Comment not found or not owned by user") {
      return NextResponse.json({ message: "Comment not found" }, { status: 404 });
    }
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  PUT: async () => handler,
});
