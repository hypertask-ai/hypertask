import { parseTaskId, type TaskId } from '@/lib/ids';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams';
import { attachmentsDownloadOperation } from '@/lib/mcp/registry/attachments';
import { readQueryParams } from '@/lib/mcp/registry/list-fields';
import { NextRequest, NextResponse } from 'next/server';

type DownloadTask = { id: number };

type DownloadAttachment = {
  fileName: string;
  fileType: string;
  fileSize: string | number | bigint | null;
  fileSource: string;
};

type DownloadedAttachment = {
  buffer: Buffer;
  contentType: string;
};

export type AttachmentDownloadDependencies<TContext> = {
  checkRateLimit: (request: NextRequest) => Promise<Response | null>;
  validateAuth: (request: NextRequest) => Promise<TContext | null>;
  authorizeRead: (context: TContext) => Promise<Response | null>;
  findTask: (context: TContext, taskId: TaskId) => Promise<DownloadTask | null>;
  findAttachment: (taskId: TaskId, attachmentId: number) => Promise<DownloadAttachment | null>;
  fetchAttachment: (url: string, signal: AbortSignal) => Promise<DownloadedAttachment>;
  normalizeMime: (value: string) => string;
  isStorageFetchError: (error: unknown) => boolean;
  recordMeasuredSize?: (attachmentId: number, size: number) => Promise<void>;
};

const LEGACY_UNMEASURED_SIZE = 1;

type StoredSize =
  | { kind: 'measured'; size: number }
  | { kind: 'unmeasured' }
  | { kind: 'invalid' };

function readStoredSize(value: string | number | bigint | null): StoredSize {
  if (value === null || value === undefined) return { kind: 'unmeasured' };
  if (typeof value === 'string' && !/^(0|[1-9]\d*)$/.test(value)) {
    return { kind: 'invalid' };
  }
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0) return { kind: 'invalid' };
  if (size === LEGACY_UNMEASURED_SIZE) return { kind: 'unmeasured' };
  return { kind: 'measured', size };
}

function downloadName(value: string): string {
  return value.replace(/[\r\n"\\/]/g, '_').trim().slice(0, 255) || 'attachment';
}

export function createAttachmentDownloadHandler<TContext>(
  dependencies: AttachmentDownloadDependencies<TContext>
) {
  return async function downloadAttachment(request: NextRequest) {
    const rateLimited = await dependencies.checkRateLimit(request);
    if (rateLimited) return rateLimited;

    const context = await dependencies.validateAuth(request);
    if (!context) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401 }
      );
    }

    const scopeError = await dependencies.authorizeRead(context);
    if (scopeError) return scopeError;

    const { restRequest } = attachmentsDownloadOperation;
    const query = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams));
    if (!query.success) {
      return NextResponse.json(
        { success: false, error: 'task_id and attachment_id must be positive integers.' },
        { status: 400 }
      );
    }

    const { task_id: rawTaskId, attachment_id: attachmentId } = query.data;
    const outOfRange = findIdParamOutOfRange({ task_id: rawTaskId, attachment_id: attachmentId });
    if (outOfRange) {
      return NextResponse.json(
        { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
        { status: 400 }
      );
    }

    const parsedTaskId = parseTaskId(rawTaskId);
    if (!parsedTaskId.ok) {
      return NextResponse.json(
        { success: false, error: 'task_id and attachment_id must be positive integers.' },
        { status: 400 }
      );
    }

    const task = await dependencies.findTask(context, parsedTaskId.value);
    const authorizedTaskId = parseTaskId(task?.id);
    if (!authorizedTaskId.ok) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      );
    }

    const attachment = await dependencies.findAttachment(authorizedTaskId.value, attachmentId);
    if (!attachment) {
      return NextResponse.json(
        { success: false, error: 'Attachment not found or access denied' },
        { status: 404 }
      );
    }

    try {
      const fetched = await dependencies.fetchAttachment(attachment.fileSource, request.signal);
      const stored = readStoredSize(attachment.fileSize);
      if (
        stored.kind === 'invalid' ||
        (stored.kind === 'measured' && fetched.buffer.length !== stored.size)
      ) {
        return NextResponse.json(
          { success: false, error: 'Attachment integrity check failed.' },
          { status: 409 }
        );
      }

      const declaredType = dependencies.normalizeMime(attachment.fileType);
      if (declaredType !== 'application/octet-stream' && fetched.contentType !== declaredType) {
        return NextResponse.json(
          { success: false, error: 'Attachment content type did not match its metadata.' },
          { status: 409 }
        );
      }

      if (stored.kind === 'unmeasured' && dependencies.recordMeasuredSize) {
        try {
          await dependencies.recordMeasuredSize(attachmentId, fetched.buffer.length);
        } catch (error) {
          console.warn('[MCP attachment size repair]', error);
        }
      }

      const fileName = downloadName(attachment.fileName);
      const asciiFileName = fileName.replace(/[^\x20-\x7E]/g, '_');
      return new NextResponse(new Uint8Array(fetched.buffer), {
        status: 200,
        headers: {
          'Cache-Control': 'private, no-store',
          'Content-Disposition': `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          'Content-Length': String(fetched.buffer.length),
          'Content-Type': declaredType || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      console.warn('[MCP attachment download]', error);
      return NextResponse.json(
        {
          success: false,
          error: dependencies.isStorageFetchError(error)
            ? 'Attachment storage is temporarily unavailable.'
            : 'Failed to download attachment.',
        },
        { status: 502 }
      );
    }
  };
}
