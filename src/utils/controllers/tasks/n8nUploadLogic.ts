import {
  MCP_ATTACHMENT_MAX_BATCH_BYTES,
  MCP_ATTACHMENT_MAX_BYTES,
  MCP_ATTACHMENT_MAX_FILES,
} from "@/lib/mcp/attachments/constants";
import {
  formatUploadBytes,
  UPLOAD_MAX_FILE_BYTES,
  UPLOAD_MAX_REQUEST_BYTES,
} from "@/lib/storage/uploadLimits";

const LEGACY_UPLOAD_MAX_BATCH_REQUEST_BYTES =
  MCP_ATTACHMENT_MAX_BATCH_BYTES + 1024 * 1024;

export const LEGACY_UPLOAD_MAX_REQUEST_BYTES = Math.min(
  LEGACY_UPLOAD_MAX_BATCH_REQUEST_BYTES,
  UPLOAD_MAX_REQUEST_BYTES
);

export type UploadFile = {
  buffer: Buffer;
  fileName: string;
  fileType: string | null;
};

export class UploadRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "UploadRequestError";
  }
}

function parseBoundary(contentType: string): string | null {
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) return null;
  const match = contentType.match(
    /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;\s]+))/i
  );
  const boundary = match?.[1] ?? match?.[2];
  return boundary && boundary.length <= 70 ? boundary : null;
}

export function resolveUploadBoundary(contentType: string | undefined): string {
  if (typeof contentType !== "string") {
    throw new UploadRequestError("Invalid content type", 400);
  }

  const boundary = parseBoundary(contentType);
  if (!boundary) {
    throw new UploadRequestError("Invalid multipart boundary", 400);
  }
  return boundary;
}

export function extractFilesFromMultipart(
  buffer: Buffer,
  boundary: string
): UploadFile[] {
  const delimiter = Buffer.from(`--${boundary}`);
  const headerTerminator = Buffer.from("\r\n\r\n");
  const boundaryIndices: number[] = [];
  let searchPos = 0;

  while (searchPos < buffer.length) {
    const index = buffer.indexOf(delimiter, searchPos);
    if (index === -1) break;
    if (
      index === 0 ||
      (index >= 2 && buffer[index - 2] === 0x0d && buffer[index - 1] === 0x0a)
    ) {
      const suffixStart = index + delimiter.length;
      const isPartDelimiter =
        buffer[suffixStart] === 0x0d && buffer[suffixStart + 1] === 0x0a;
      const isClosingDelimiter =
        buffer[suffixStart] === 0x2d && buffer[suffixStart + 1] === 0x2d;
      if (isPartDelimiter || isClosingDelimiter) {
        boundaryIndices.push(index);
      }
    }
    searchPos = index + delimiter.length;
  }

  const files: UploadFile[] = [];
  let totalFileBytes = 0;
  for (let i = 0; i < boundaryIndices.length - 1; i += 1) {
    const partStart = boundaryIndices[i] + delimiter.length;
    const partEnd = boundaryIndices[i + 1];
    const part = buffer.subarray(partStart, partEnd);
    const headerEndIndex = part.indexOf(headerTerminator);
    if (headerEndIndex === -1 || headerEndIndex > 16 * 1024) continue;

    const headerText = part.subarray(0, headerEndIndex).toString("utf8");
    const filenameMatch = headerText.match(
      /Content-Disposition:[^\r\n]*\bfilename="([^"]+)"/i
    );
    if (!filenameMatch) continue;
    if (files.length >= MCP_ATTACHMENT_MAX_FILES) {
      throw new UploadRequestError(
        `A maximum of ${MCP_ATTACHMENT_MAX_FILES} files may be uploaded at once`,
        413
      );
    }

    const fileName = filenameMatch[1];
    if (Buffer.byteLength(fileName, "utf8") > 255) {
      throw new UploadRequestError("File name exceeds the 255-byte limit", 400);
    }
    const contentTypeMatch = headerText.match(/(?:^|\r\n)Content-Type:\s*([^\r\n]+)/i);
    const extension = fileName.split(".").pop()?.toLowerCase();
    const fileType =
      contentTypeMatch?.[1].trim() ||
      (extension ? getMimeTypeFromExtension(extension) : null);
    const fileStart = headerEndIndex + headerTerminator.length;
    const fileEnd = Math.max(fileStart, part.length - 2);
    const fileBuffer = part.subarray(fileStart, fileEnd);

    if (fileBuffer.length > UPLOAD_MAX_FILE_BYTES) {
      throw new UploadRequestError(
        `File "${fileName}" exceeds the ${formatUploadBytes(UPLOAD_MAX_FILE_BYTES)} limit`,
        413
      );
    }
    if (fileBuffer.length > MCP_ATTACHMENT_MAX_BYTES) {
      throw new UploadRequestError(
        `File "${fileName}" exceeds the ${MCP_ATTACHMENT_MAX_BYTES / 1024 / 1024} MB limit`,
        413
      );
    }
    totalFileBytes += fileBuffer.length;
    if (totalFileBytes > UPLOAD_MAX_REQUEST_BYTES) {
      throw new UploadRequestError(
        `Combined file size exceeds the ${formatUploadBytes(UPLOAD_MAX_REQUEST_BYTES)} limit`,
        413
      );
    }
    if (totalFileBytes > MCP_ATTACHMENT_MAX_BATCH_BYTES) {
      throw new UploadRequestError("Combined file size exceeds the 30 MB limit", 413);
    }

    files.push({ buffer: fileBuffer, fileName, fileType });
  }

  return files;
}

function getMimeTypeFromExtension(extension: string): string {
  const mimeTypes: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
    xml: "application/xml",
    html: "text/html",
    css: "text/css",
    js: "application/javascript",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    zip: "application/zip",
    apk: "application/vnd.android.package-archive",
    rar: "application/x-rar-compressed",
    svg: "image/svg+xml",
  };

  return mimeTypes[extension] || "application/octet-stream";
}
