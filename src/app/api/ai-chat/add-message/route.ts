import type { AgentId, UserId } from "@/lib/ids";
import { chatAudienceWhere } from "@/lib/agents/chatContentScope";
import { loadSidebarChatRequest } from "@/lib/agents/chatAccess";
import { readJsonBody } from "@/lib/mcp/readJsonBody";
import { checkRestRateLimit } from "@/lib/api/rateLimit";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import { resolveQueuedMessageCreatedAt } from "@/lib/aiChat/queuedMessageOrder";
import prisma from "@/lib/prisma";
import {
  getHypertasksObjectSize,
  resolveOwnAiChatAttachmentKey,
  uploadAiChatAttachmentToS3,
} from "@/lib/storage/uploadTaskAttachmentToS3";
import { isValidUser } from "@/utils/edgeHelpers";
import { linkifyTicketRefs } from "@/utils/controllers/comments/linkifyTicketRefs";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

export const runtime = "nodejs";

const chatAttachmentSchema = z.object({
  fileName: z.string().optional(),
  mimeType: z.string().nullable().optional(),
  url: z.string().optional(),
  fileSource: z.string().optional(),
});

const addMessageSchema = z.object({
  sessionId: z.string().min(1),
  message: z.object({
    role: z.enum(["human", "assistant"]),
    content: z.string(),
    precedesMessageId: z.string().optional(),
    attachments: z.array(chatAttachmentSchema).optional(),
  }),
});

type IncomingAttachment = {
  fileName?: string;
  mimeType?: string | null;
  url?: string;
  fileSource?: string;
};

type UploadedAttachment = {
  fileName: string;
  mimeType: string;
  fileSize: string;
  fileSource: string;
};

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function parseDataUrlToBuffer(dataUrl: string): {
  mimeType: string;
  buffer: Buffer;
} {
  const dataUrlRegex = /^data:([^;]+);base64,(.+)$/;
  const match = dataUrl.match(dataUrlRegex);
  if (!match) {
    throw new Error("Attachment must be a valid base64 data URL");
  }

  const [, mimeTypeRaw, base64Payload] = match;
  const mimeType = mimeTypeRaw || "application/octet-stream";
  const buffer = Buffer.from(base64Payload, "base64");

  if (!buffer.length) {
    throw new Error("Attachment payload is empty");
  }

  return { mimeType, buffer };
}

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn("[ai-chat/add-message] current user lookup failed", { errorName: error instanceof Error ? error.name : "unknown" });
      return null;
    });
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser((await cookies()).get("nookies_user")?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userId = user.id;

    if (currentUser) {
      const limited = await checkRestRateLimit(currentUser.userId as UserId, "write");
      if (limited) return limited;
    }

    let body: Awaited<ReturnType<typeof request.json>>;
    let jsonError: unknown;
    const result = await readJsonBody<typeof body>({
      json: async () => {
        try {
          body = await request.json();
          return body;
        } catch (error) {
          jsonError = error;
          throw error;
        }
      },
    } as Request, {
      invalidJson: () => { throw jsonError },
      invalidObject: () => NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 }),
    });
    if (result.ok) {
      const parsed = addMessageSchema.safeParse(result.body);
      if (!parsed.success) {
        return NextResponse.json(
          { success: false, error: "sessionId and message are required" },
          { status: 400 },
        );
      }
      body = parsed.data;
    }
    const { sessionId, message: messageData } = body;
    const findSession = () => prisma.chatSession.findFirst({
      where: {
        id: sessionId,
        userId,
        ...chatAudienceWhere({ userId: userId as UserId, agentId: currentUser?.agentId as AgentId | null | undefined }),
      },
      select: {
        id: true,
        agentId: true,
      },
    });
    const [sidebarResult, sessionResult] = await Promise.allSettled([
      loadSidebarChatRequest(request, sessionId),
      findSession(),
    ]);
    const sidebarAccess = settledValue(sidebarResult);
    if (!sidebarAccess.ok) return NextResponse.json({ success: false, error: sidebarAccess.error }, { status: sidebarAccess.status });
    const incomingAttachments: IncomingAttachment[] = Array.isArray(
      messageData?.attachments
    )
      ? messageData.attachments
      : [];

    const session = settledValue(sessionResult);
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Session not found" },
        { status: 404 }
      );
    }

    const storeAttachment = async (
      attachment: IncomingAttachment,
      source: string,
      index: number,
    ): Promise<UploadedAttachment> => {
      const fileName =
        attachment.fileName || `chat-attachment-${Date.now()}-${index}`;

      const ownKey = resolveOwnAiChatAttachmentKey(source, sessionId);
      if (ownKey) {
        const existingSize = await getHypertasksObjectSize(ownKey);
        return {
          fileName,
          mimeType: attachment.mimeType || "application/octet-stream",
          fileSize: String(existingSize ?? 0),
          fileSource: source,
        };
      }

      const { mimeType: parsedMimeType, buffer } = parseDataUrlToBuffer(source);
      const mimeType = attachment.mimeType || parsedMimeType;
      const fileSource = await uploadAiChatAttachmentToS3(
        buffer,
        fileName,
        mimeType,
        sessionId
      );

      return { fileName, mimeType, fileSize: String(buffer.length), fileSource };
    };

    const [attachmentsResult, contentResult] = await Promise.allSettled([
      Promise.allSettled(
        incomingAttachments.flatMap((attachment, index) => {
          const source = attachment?.url ?? attachment?.fileSource;
          return source ? [storeAttachment(attachment, source, index)] : [];
        }),
      ),
      messageData.role === "assistant"
        ? linkifyTicketRefs(messageData.content, userId).catch((err) => {
            console.error("linkifyTicketRefs failed, saving unlinked:", err);
            return messageData.content;
          })
        : Promise.resolve(messageData.content),
    ]);
    const uploadedAttachments = settledValue(attachmentsResult).map((result) => settledValue(result));
    const content = settledValue(contentResult);

    const message = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${sessionId} FOR UPDATE`;
      await tx.chatSession.update({
        where: { id: sessionId },
        data: {
          updatedAt: new Date(),
        },
        select: { id: true },
      });
      const createdAt = await resolveQueuedMessageCreatedAt(
        messageData.role,
        messageData.precedesMessageId,
        (id) => tx.chatMessage.findFirst({ where: { id, sessionId, role: "assistant" }, select: { createdAt: true } })
      );
      const data = {
        sessionId,
        content,
        createdAt,
        role: messageData.role,
        isDelivered: true,
        authorUserId: messageData.role === "human" ? user.id : null,
        authorAgentId:
          messageData.role === "assistant" ? session.agentId : null,
      };
      if (uploadedAttachments.length === 0) {
        const createdMessage = await tx.chatMessage.create({ data });
        return { ...createdMessage, attachments: [] };
      }
      return tx.chatMessage.create({
        data: {
          ...data,
          attachments: {
            create: uploadedAttachments.map((attachment) => ({
              fileType: attachment.mimeType,
              fileSource: attachment.fileSource,
              fileName: attachment.fileName,
              fileSize: attachment.fileSize,
            })),
          },
        },
        include: {
          attachments: true,
        },
        relationLoadStrategy: "join",
      });
    }, { isolationLevel: "ReadCommitted" });

    return NextResponse.json({ message }, { status: 200 });
  } catch (error: any) {
    console.error("🚀 ~ POST ~ Error adding chat message", error);

    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to add chat message",
      },
      { status: 500 }
    );
  }
}
