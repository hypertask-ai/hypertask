import type { TaskId, UserId } from "@/lib/ids";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { NextResponse } from "next/server";
import { z } from "zod";
import { legacyTaskWriteSession, taskWriteRoute, type TaskWriteRoute } from "./route";
import { isHeicPreviewUrl } from "@/lib/media/heicPreview";
import {
  DIRECT_UPLOAD_MAX_BATCH_BYTES,
  DIRECT_UPLOAD_MAX_FILES,
  DIRECT_UPLOAD_MAX_FILE_BYTES,
} from "@/lib/storage/directUpload";
import {
  signTaskAttachmentLinkReceipt,
  TASK_ATTACHMENT_LINK_RECEIPT_TTL_SECONDS,
  verifyTaskAttachmentLinkReceipt,
  verifyUploadGrant,
} from "@/lib/storage/uploadGrant";
import {
  discardTaskAttachment,
  linkTaskAttachment,
  TaskAttachmentLinkError,
} from "@/lib/storage/linkTaskAttachment";
import { broadcastTaskChange } from "@/lib/realtime/server";
import {
  getHypertasksS3Client,
  HYPERTASKS_S3_BUCKET,
} from "@/lib/storage/hypertasksS3";
import { TASK_ATTACHMENT_PREFIX } from "@/lib/storage/uploadTaskAttachmentToS3";


const KEY_PATTERN = new RegExp(`^${TASK_ATTACHMENT_PREFIX}/[A-Za-z0-9._/-]+$`);

export function parseKeys(
  value: unknown,
  field: string,
  granted?: string[]
): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > DIRECT_UPLOAD_MAX_FILES * 2) {
    throw new Error(`Invalid "${field}"`);
  }
  return value.map((key) => {
    if (typeof key !== "string" || !KEY_PATTERN.test(key) || key.includes("..")) {
      throw new Error(`Invalid "${field}"`);
    }
    if (granted && !granted.includes(key)) {
      throw new Error(`Invalid "${field}"`);
    }
    return key;
  });
}

const route = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Invalid request",
  allowNullBody: true,
  allowMissingBodyAgentId: true,
  operation: async (body, session) => {
    if (body?.action === "verify-task-attachments") {
      const taskId = Number(body?.taskId) as TaskId;
      const sources = body?.sources;
      if (
        !Number.isSafeInteger(taskId) || taskId <= 0 ||
        !Array.isArray(sources) ||
        sources.some((source) => typeof source !== "string")
      ) {
        return NextResponse.json({ error: "Invalid attachment verification request" }, { status: 400 });
      }
      try {
        const [{ default: prisma }, { verifyTaskAttachmentLinks }] = await Promise.all([
          import("@/lib/prisma"),
          import("@/lib/storage/verifyTaskAttachmentLinks"),
        ]);
        await verifyTaskAttachmentLinks(prisma, sources, { taskId, verifyExisting: true }, {
          actorUserId: session.userId, agentId: session.agentId, entryPoint: "tasks.uploadFinalize.verify",
        });
        return NextResponse.json({ success: true }, { status: 200 });
      } catch (error) {
        if (isPlanLimitReachedError(error)) {
          const response = planLimitResponse(error);
          return NextResponse.json(response.body, { status: response.status });
        }
        if (error instanceof TaskAttachmentLinkError) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }

    if (body?.action === "link-task-attachment") {
      const taskId = Number(body?.taskId);
      const receipt = verifyTaskAttachmentLinkReceipt(body?.receipt);
      if (!Number.isSafeInteger(taskId) || taskId <= 0 || !receipt) {
        return NextResponse.json({ error: "Invalid attachment link request" }, { status: 400 });
      }
      if (receipt.userId !== session.userId) {
        return NextResponse.json({ error: "This upload cannot be linked" }, { status: 403 });
      }
      try {
        const attachment = await linkTaskAttachment(taskId as TaskId, session.userId as UserId, receipt);
        try {
          await broadcastTaskChange(taskId as TaskId, { originUserId: session.userId as UserId });
        } catch (error) {
          console.warn("[uploadFinalize] task realtime delivery failed", error);
        }
        return NextResponse.json({ success: true, attachment }, { status: 200 });
      } catch (error) {
        if (isPlanLimitReachedError(error)) {
          const response = planLimitResponse(error);
          return NextResponse.json(response.body, { status: response.status });
        }
        if (error instanceof TaskAttachmentLinkError) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error("[uploadFinalize] Could not link attachment", error);
        return NextResponse.json({ error: "Could not link attachment" }, { status: 500 });
      }
    }

    if (body?.action === "discard-task-attachment") {
      const receipt = verifyTaskAttachmentLinkReceipt(body?.receipt);
      if (
        !receipt ||
        !KEY_PATTERN.test(receipt.key) ||
        receipt.key.includes("..")
      ) {
        return NextResponse.json({ error: "Invalid attachment discard request" }, { status: 400 });
      }
      if (receipt.userId !== session.userId) {
        return NextResponse.json({ error: "This upload cannot be discarded" }, { status: 403 });
      }
      try {
        const discarded = await discardTaskAttachment(session.userId as UserId, receipt);
        return NextResponse.json({ success: true, discarded }, { status: 200 });
      } catch (error) {
        if (error instanceof TaskAttachmentLinkError) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error("[uploadFinalize] Could not discard attachment", error);
        return NextResponse.json({ error: "Could not discard attachment" }, { status: 500 });
      }
    }

    const grant = verifyUploadGrant((body as { grant?: unknown })?.grant);
    if (!grant || grant.userId !== session.userId) {
      return NextResponse.json({ error: "This upload cannot be finalized", code: "GRANT_INVALID" }, { status: 403 });
    }

    const issueTaskLinkReceipts = body?.issueTaskLinkReceipts === true;
    if (issueTaskLinkReceipts && !grant.taskLinkFiles) {
      return NextResponse.json({ error: "This upload cannot be linked to a task" }, { status: 403 });
    }

    let keep: string[];
    let discard: string[];
    try {
      keep = parseKeys((body as { keep?: unknown })?.keep, "keep", grant.keys);
      discard = parseKeys(
        (body as { discard?: unknown })?.discard,
        "discard",
        grant.keys
      );
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid request" }, { status: 400 });
    }

    const s3 = getHypertasksS3Client();
    const remove = async (key: string) => {
      try {
        await s3.deleteObject({ Bucket: HYPERTASKS_S3_BUCKET, Key: key }).promise();
      } catch (error) {
        console.warn("[uploadFinalize] Could not delete a discarded upload", error instanceof Error ? error.message : "unknown");
      }
    };

    await Promise.all(discard.map(remove));

    const sizes = await Promise.all(
      keep.map(async (key) => {
        try {
          const head = await s3
            .headObject({ Bucket: HYPERTASKS_S3_BUCKET, Key: key })
            .promise();
          return head.ContentLength ?? 0;
        } catch (error) {
          console.warn("[uploadFinalize] Could not read an uploaded file", error instanceof Error ? error.message : "unknown");
          return null;
        }
      })
    );

    const unreadable = keep.filter((_key, index) => sizes[index] === null);
    if (unreadable.length > 0) {
      return NextResponse.json({ error: "That upload could not be verified", code: "UPLOAD_UNVERIFIED" }, { status: 409 });
    }

    const verified = sizes as number[];
    const total = verified.reduce((sum, size) => sum + size, 0);
    const oversized =
      total > DIRECT_UPLOAD_MAX_BATCH_BYTES
        ? keep
        : keep.filter((_key, index) => verified[index] > DIRECT_UPLOAD_MAX_FILE_BYTES);

    if (oversized.length > 0) {
      await Promise.all(oversized.map(remove));
    }

    if (oversized.length > 0) {
      return NextResponse.json({
        error: "That upload is larger than the limit and was removed.",
        code: "UPLOAD_TOO_LARGE",
      }, { status: 413 });
    }

    const taskLinkReceipts = issueTaskLinkReceipts
      ? keep
          .map((key, index) => ({ key, index }))
          .filter(({ key }) => !isHeicPreviewUrl(key))
          .map(({ key, index }) => {
            const file = grant.taskLinkFiles?.find(
              (candidate) => candidate.key === key,
            );
            if (!file) return null;
            return signTaskAttachmentLinkReceipt(
              {
                userId: session.userId as UserId,
                key,
                fileName: file.fileName,
                contentType: file.contentType,
                fileSize: verified[index],
              },
              TASK_ATTACHMENT_LINK_RECEIPT_TTL_SECONDS,
            );
          })
      : undefined;
    if (taskLinkReceipts?.some((receipt) => receipt === null)) {
      return NextResponse.json({ error: "Upload metadata is incomplete" }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      ...(taskLinkReceipts ? { taskLinkReceipts } : {}),
    }, { status: 200 });
  },
});

export const POST: TaskWriteRoute = async (request) => {
  const session = await legacyTaskWriteSession(request, true);
  if (!session) return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
  return route(request, session);
};
