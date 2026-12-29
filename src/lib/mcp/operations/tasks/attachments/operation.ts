import type { AgentId, CommentId, TaskId, UserId } from '@/lib/ids';
import { assertUploadAllowedForProject, isPlanLimitsEnabled } from '@/lib/planLimits';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '@/lib/mcp/listParams';
import { refusalOf, refusalResponse } from '@/lib/api/refusal';
import { reportServerFault, wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { NextRequest, NextResponse } from 'next/server';
import { validateMcpAuth, checkMcpRateLimit } from '@/lib/mcp/auth';
import prisma from '@/lib/prisma';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { requireRole } from '@/lib/mcp/agents/scopes';
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import type { z } from 'zod';
import type { attachmentsUploadOperation } from '@/lib/mcp/registry/attachments';
import { parseAndValidateAttachmentsBody } from '@/lib/mcp/attachments/validateBody';
import {
  McpAttachmentRequestBodyError,
  readMcpAttachmentJsonBody,
} from '@/lib/mcp/attachments/readRequestBody';
import {
  AttachmentBatchError,
  AttachmentInputRefusalError,
} from '@/lib/mcp/attachments/storeBatch';
import { storeAttachmentBatchWithTargetLock } from '@/lib/mcp/attachments/storeLockedBatch';
import {
  McpAttachmentFetchError,
  safeFetchAttachmentUrl,
} from '@/lib/mcp/attachments/safeFetch';
import { normalizeMime } from '@/lib/mcp/attachments/constants';
import { createAttachmentDownloadHandler } from '@/lib/mcp/attachments/downloadHandler';
import {
  broadcastTaskChange,
  broadcastTaskComment,
} from '@/lib/realtime/server';

export const maxDuration = 700;

export const GET = wrapMcpRoute(createAttachmentDownloadHandler({
  checkRateLimit: checkMcpRateLimit,
  validateAuth: validateMcpAuth,
  authorizeRead: async (ctx) => ctx.agentId ? requireRole(ctx, 'read') : null,
  findTask: (ctx, taskId) => findTaskByIdentifier(
    ctx.user,
    { task_id: taskId, ticket_number: null, unique_index: null, project_id: null },
    ctx.agentId, undefined, ctx.teamScope
  ),
  findAttachment: (taskId, attachmentId) => prisma.attachment.findFirst({
    where: { id: attachmentId, taskId },
    select: { fileName: true, fileType: true, fileSize: true, fileSource: true },
  }),
  fetchAttachment: safeFetchAttachmentUrl,
  normalizeMime,
  isStorageFetchError: (error) => error instanceof McpAttachmentFetchError,
  recordMeasuredSize: async (attachmentId, size) => {
    await prisma.attachment.updateMany({
      where: { id: attachmentId, OR: [{ fileSize: null }, { fileSize: '1' }] },
      data: { fileSize: String(size) },
    });
  },
}));

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
      { status: 401 }
    );
  }
  if (ctx.agentId) {
    const scopeError = await requireRole(ctx, 'write');
    if (scopeError) return scopeError;
  }
  const user = ctx.user;
  let body: unknown;
  try {
    body = await readMcpAttachmentJsonBody(request);
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof McpAttachmentRequestBodyError
            ? error.message
            : 'Request body must be valid JSON',
      },
      {
        status:
          error instanceof McpAttachmentRequestBodyError ? error.status : 400,
      }
    );
  }

  let parsed: ReturnType<typeof parseAndValidateAttachmentsBody>;
  try {
    parsed = parseAndValidateAttachmentsBody(body);
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    return NextResponse.json(
      { success: false, error: (e as Error).message },
      { status }
    );
  }

  const outOfRange = findIdParamOutOfRange({ comment_id: parsed.comment_id });
  if (outOfRange) {
    return NextResponse.json(
      { success: false, error: idOutOfRangeMessage(outOfRange), code: 'invalid_field' },
      { status: 400 }
    );
  }

  let task: Awaited<ReturnType<typeof findTaskByIdentifier>>;
  try {
    task = await findTaskByIdentifier(
      user,
      {
        task_id: parsed.task_id ?? null,
        ticket_number: parsed.ticket_number ?? null,
        unique_index: parsed.unique_index ?? null,
        project_id: parsed.project_id ?? null,
      },
      ctx.agentId, undefined, ctx.teamScope
    );
  } catch (error) {
    const response = taskIdentifierErrorResponse(error);
    if (response) return response;
    throw error;
  }

  if (!task) {
    return NextResponse.json(
      { success: false, error: 'Task not found or access denied' },
      { status: 404 }
    );
  }

  let descriptionId: string | null = null;
  let commentId: CommentId | null = null;
  let mayRewriteTargetText = true;

  if (parsed.comment_id !== undefined) {
    const comment = await prisma.comment.findFirst({
      where: {
        id: parsed.comment_id,
        taskId: task.id,
        task: { project: getProjectWhere(user.id, ctx.agentId, ctx.teamScope) },
      },
      select: { id: true, creatorId: true },
    });
    if (!comment) {
      return NextResponse.json(
        { success: false, error: 'Comment not found or does not belong to this task' },
        { status: 404 }
      );
    }
    commentId = comment.id as CommentId;
    mayRewriteTargetText = comment.creatorId === user.id;
  } else {
    const description = await prisma.description.findUnique({
      where: { taskId: task.id },
      select: { id: true },
    });
    if (!description) {
      return NextResponse.json(
        { success: false, error: 'Task description not found' },
        { status: 404 }
      );
    }
    descriptionId = description.id;
  }

  return withIdempotentResponse(
    { request, operation: 'attach_files', ctx, projectId: task.projectId, requestBody: body },
    async () => {
  try {
    const planLimitContext = await isPlanLimitsEnabled(user.id) ? {
      actorUserId: user.id, agentId: ctx.agentId, entryPoint: 'mcp.tasks.attachments',
    } : undefined;
    const targetKey = commentId !== null ? `comment-${commentId}` : `description-${descriptionId}`;
    const createdAttachments = await storeAttachmentBatchWithTargetLock(
      prisma,
      parsed.files,
      { taskId: task.id as TaskId, targetKey },
      {
        taskId: task.id as TaskId,
        userId: ctx.user.id as UserId,
        agentId: ctx.agentId as AgentId | null,
        teamScope: ctx.teamScope,
        commentId,
        descriptionId,
        ...(planLimitContext ? { planLimitContext } : {}),
        inlineImages: mayRewriteTargetText && parsed.inline_images !== false,
      },
      planLimitContext ? {
        assertFileSize: (bytes) => assertUploadAllowedForProject(task.projectId, bytes, planLimitContext),
      } : {}
    );

    if (commentId !== null) {
      void broadcastTaskComment(task.id);
    } else {
      void broadcastTaskChange(task.id as TaskId);
    }

    return NextResponse.json({
      success: true,
      attachment_status: 'complete',
      attachments: createdAttachments.map((created) => ({
        id: created.id,
        fileName: created.fileName,
        fileType: created.fileType,
        fileSize: created.fileSize,
        url: created.fileSource,
      })),
    } satisfies z.infer<typeof attachmentsUploadOperation.response>);
  } catch (e) {
    const inputRefusal = e instanceof AttachmentInputRefusalError ? e : null;
    const refusal = refusalOf(e);
    if (refusal && !inputRefusal) return refusalResponse(refusal);
    const batchError = e instanceof AttachmentBatchError ? e : null;
    const failedFiles = batchError?.failedFiles ?? inputRefusal?.failedFiles ?? [];
    const status = batchError ? batchError.status : inputRefusal ? inputRefusal.refusal.status : 500;
    if (status >= 500) {
      reportServerFault(request, e);
    } else {
      console.warn('[MCP attachments] caller error', {
        status,
        error: e instanceof Error ? e.message : String(e),
      });
    }
    const partialAttachments = batchError?.attachments ?? [];
    if (partialAttachments.length > 0) {
      if (commentId !== null) {
        void broadcastTaskComment(task.id);
      } else {
        void broadcastTaskChange(task.id as TaskId);
      }
    }
    return NextResponse.json(
      {
        success: false,
        attachment_status: partialAttachments.length > 0 ? 'partial' : 'failed',
        attachments: partialAttachments.map((created) => ({
          id: created.id,
          fileName: created.fileName,
          fileType: created.fileType,
          fileSize: created.fileSize,
          url: created.fileSource,
        })),
        ...(failedFiles.length > 0 ? { failed_files: failedFiles } : {}),
        error:
          batchError || inputRefusal
            ? (e as Error).message
            : 'Failed to store attachment(s)',
        ...(batchError && !batchError.cleanupConfirmed
          ? {
              cleanup_confirmed: false,
              retry_note: 'Cleanup could not be confirmed. Retrying the same files reuses their storage keys.',
            }
          : {}),
      },
      { status: partialAttachments.length > 0 ? 200 : status }
    );
  }
    },
  );

  })(request)
}
