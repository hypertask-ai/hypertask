import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import type { UserId } from "@/lib/ids";
import {
  parseHypertasksAttachmentKeyFromUrl,
  uploadTaskAttachmentToS3,
} from "@/lib/storage/uploadTaskAttachmentToS3";
import {
  signTaskAttachmentLinkReceipt,
  TASK_ATTACHMENT_LINK_RECEIPT_TTL_SECONDS,
} from "@/lib/storage/uploadGrant";
import {
  extractFilesFromMultipart,
  LEGACY_UPLOAD_MAX_REQUEST_BYTES,
  resolveUploadBoundary,
  type UploadFile,
  UploadRequestError,
} from "@/utils/controllers/tasks/n8nUploadLogic";
import type { NextApiRequest, NextApiResponse } from "next";
import getRawBody from "raw-body";

export const config = {
  api: {
    bodyParser: false,
  },
};

export {
  extractFilesFromMultipart,
  LEGACY_UPLOAD_MAX_REQUEST_BYTES,
  UploadRequestError,
};

async function readMultipartBody(req: NextApiRequest): Promise<Buffer> {
  const contentLengthHeader = req.headers["content-length"];
  const contentLength =
    typeof contentLengthHeader === "string"
      ? Number(contentLengthHeader)
      : undefined;

  if (
    contentLength !== undefined &&
    (!Number.isSafeInteger(contentLength) || contentLength < 0)
  ) {
    throw new UploadRequestError("Invalid Content-Length", 400);
  }
  if (
    contentLength !== undefined &&
    contentLength > LEGACY_UPLOAD_MAX_REQUEST_BYTES
  ) {
    throw new UploadRequestError("Upload request is too large", 413);
  }

  try {
    return await getRawBody(req, {
      length: contentLength,
      limit: LEGACY_UPLOAD_MAX_REQUEST_BYTES,
    });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 413) {
      throw new UploadRequestError("Upload request is too large", 413);
    }
    if (status === 400) {
      throw new UploadRequestError("Malformed upload request", 400);
    }
    throw error;
  }
}

async function resolveBetterAuthSession(
  req: NextApiRequest
): Promise<{ id: number } | null> {
  const { getSessionUser } = await import("@/lib/auth/getSessionUser");
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join("; "));
  }
  const session = await getSessionUser(headers);
  return session ? { id: session.userId } : null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session =
    verifySession(req.cookies[SESSION_COOKIE]) ??
    (await resolveBetterAuthSession(req));
  if (!session) {
    return res
      .status(401)
      .json({ error: "Unauthorized", code: "SESSION_REQUIRED" });
  }

  try {
    const taskLinkRequested =
      req.headers["x-upload-purpose"] === "task-attachment-link";
    if (req.headers["x-upload-purpose"] !== undefined && !taskLinkRequested) {
      throw new UploadRequestError("Invalid upload purpose", 400);
    }
    const boundary = resolveUploadBoundary(req.headers["content-type"]);

    const rawData = await readMultipartBody(req);
    const files = extractFilesFromMultipart(rawData, boundary);
    if (files.length === 0) {
      throw new UploadRequestError("No files provided", 400);
    }

    const fileUrls = await uploadAttachmentsToS3(files);
    const taskLinkReceipts = taskLinkRequested
      ? fileUrls.map((fileUrl, index) => {
          const key = parseHypertasksAttachmentKeyFromUrl(fileUrl);
          if (!key) throw new Error("Uploaded attachment key is invalid");
          return signTaskAttachmentLinkReceipt(
            {
              userId: session.id as UserId,
              key,
              fileName: files[index].fileName,
              contentType:
                files[index].fileType || "application/octet-stream",
              fileSize: files[index].buffer.length,
            },
            TASK_ATTACHMENT_LINK_RECEIPT_TTL_SECONDS
          );
        })
      : undefined;
    return res.status(200).json({
      success: true,
      fileUrls,
      ...(taskLinkReceipts ? { taskLinkReceipts } : {}),
    });
  } catch (error) {
    if (error instanceof UploadRequestError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error("[n8nUpload] Upload failed", error);
    return res.status(500).json({ error: "Error uploading files" });
  }
}

export async function uploadAttachmentsToS3(files: UploadFile[]) {
  return Promise.all(
    files.map((file) =>
      uploadSingleAttachment(file.buffer, file.fileName, file.fileType)
    )
  );
}

export async function uploadSingleAttachment(
  buffer: Buffer,
  fileName: string,
  fileType: string | null
) {
  return uploadTaskAttachmentToS3(
    buffer,
    fileName,
    fileType || "application/octet-stream"
  );
}
