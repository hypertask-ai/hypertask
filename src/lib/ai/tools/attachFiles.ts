import type { CommentId, TaskId } from "@/lib/ids";
import { verifyTaskAttachmentLinks } from "@/lib/storage/verifyTaskAttachmentLinks";
import { assertUploadAllowedForProject, isPlanLimitsEnabled, isPlanLimitReachedError } from "@/lib/planLimits";
import { tool } from "ai";
import { z } from "zod";
import { MCP_ATTACHMENT_MAX_FILES, normalizeMime } from "@/lib/mcp/attachments/constants";
import { safeFetchAttachmentUrl, McpAttachmentFetchError } from "@/lib/mcp/attachments/safeFetch";
import { bufferMatchesDeclaredMime } from "@/lib/mcp/attachments/magicBytes";
import { parseAndValidateAttachmentsBody } from "@/lib/mcp/attachments/validateBody";
import prisma from "@/lib/prisma";
import { uploadTaskAttachmentToS3 } from "@/lib/storage/uploadTaskAttachmentToS3";
import { buildMcpTaskUrl } from "@/lib/mcp/boards/links";
import { TOOL_TASK_ID_DESCRIPTION } from "@/lib/ai/tools/constants";
import { withToolErrors, resolveTaskForTool } from "@/lib/ai/tools/execution";
import { deriveChatAttachmentFilename, sanitizeForJson } from "@/lib/ai/tools/helpers";
import { errorMessage } from "@/lib/ai/chatStream/errors";

import type { ToolContext } from "./context";

export function createAttachFilesTool(context: ToolContext) {
  const { sendStatus, user } = context;
  return {
    hypertask_attach_files: tool({
      description:
        "Attach files from public URLs to a task description or to an existing task comment. URL-sourced only; chat cannot upload local files or base64 data.",
      inputSchema: z.object({
        task_id: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(TOOL_TASK_ID_DESCRIPTION),
        ticket_number: z
          .string()
          .optional()
          .describe(
            "Ticket number such as HTPR-1234. Prefer this when the user gives a ticket number; do not also invent task_id."
          ),
        unique_index: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Task's board-local numeric index. Only pass with project_id; do not use it by itself."
          ),
        project_id: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Project/board id required with unique_index and useful to disambiguate ticket_number. Omit when only task_id is known."
          ),
        comment_id: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Existing comment id on the task. Only pass when attaching to that specific comment; omit to attach to the task description."
          ),
        attachments: z
          .array(
            z.object({
              url: z
                .string()
                .url()
                .describe(
                  "Public http(s) URL to fetch. Do not pass local file paths, data URLs, private intranet URLs, or already-uploaded local files."
                ),
              filename: z
                .string()
                .max(255)
                .optional()
                .describe(
                  "Optional display filename without path segments. Omit to derive a filename from the URL or MIME type."
                ),
            })
          )
          .min(1)
          .max(MCP_ATTACHMENT_MAX_FILES)
          .describe(
            "Files to attach from URLs only. Do not include content_type, base64 data, or local upload handles."
          ),
      }),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_attach_files");
        const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        };
        const [taskRead, planLimitsRead] = await Promise.allSettled([
          resolveTaskForTool(user, {
            task_id: input.task_id,
            ticket_number: input.ticket_number,
            unique_index: input.unique_index,
            project_id: input.project_id,
          }),
          isPlanLimitsEnabled(user.id),
        ]);
        const taskResult = settledValue(taskRead);
        if (taskResult.error) {
          return { success: false, error: taskResult.error };
        }

        const task = taskResult.task;
        if (!task) {
          return { success: false, error: "Task not found or access denied" };
        }

        const planLimitContext = settledValue(planLimitsRead) ? {
          actorUserId: user.id, agentId: context.actingAgentId, entryPoint: "ai.attach-files",
        } : undefined;

        const fetchedByIndex: Array<{ buffer: Buffer; contentType: string }> = [];
        const filesForValidation: Array<{
          filename: string;
          content_type: string;
          url: string;
        }> = [];

        let pendingBytes = 0;
        for (const [index, attachment] of input.attachments.entries()) {
          let fetched: { buffer: Buffer; contentType: string };
          try {
            fetched = await safeFetchAttachmentUrl(attachment.url);
          } catch (error) {
            if (error instanceof McpAttachmentFetchError) {
              return { success: false, error: error.message };
            }
            throw error;
          }

          if (!bufferMatchesDeclaredMime(fetched.buffer, fetched.contentType)) {
            return {
              success: false,
              error: "Downloaded content does not match declared content type",
            };
          }

          if (planLimitContext) {
            await assertUploadAllowedForProject(task.projectId, fetched.buffer.length, planLimitContext, { pendingBytes });
            pendingBytes += fetched.buffer.length;
          }

          fetchedByIndex.push(fetched);
          filesForValidation.push({
            filename:
              attachment.filename?.trim() ||
              deriveChatAttachmentFilename(
                attachment.url,
                fetched.contentType,
                index
              ),
            content_type: fetched.contentType,
            url: attachment.url,
          });
        }

        let parsed: ReturnType<typeof parseAndValidateAttachmentsBody>;
        try {
          parsed = parseAndValidateAttachmentsBody({
            task_id: task.id,
            comment_id: input.comment_id,
            files: filesForValidation,
          });
        } catch (error) {
          return { success: false, error: errorMessage(error) };
        }

        let descriptionId: string | null = null;
        let commentId: CommentId | number | null = null;

        const [commentRead, descriptionRead, taskForUrlRead] = await Promise.allSettled([
          parsed.comment_id !== undefined
            ? prisma.comment.findFirst({
                where: { id: parsed.comment_id, taskId: task.id },
                select: { id: true },
              })
            : null,
          parsed.comment_id === undefined
            ? prisma.description.findUnique({
                where: { taskId: task.id },
                select: { id: true },
              })
            : null,
          prisma.task.findUnique({
            where: { id: task.id },
            select: { uniqueIndex: true },
          }),
        ]);

        if (parsed.comment_id !== undefined) {
          const comment = settledValue(commentRead);
          if (!comment) {
            return {
              success: false,
              error: "Comment not found or does not belong to this task",
            };
          }
          commentId = comment.id;
        } else {
          const description = settledValue(descriptionRead);
          if (!description) {
            return { success: false, error: "Task description not found" };
          }
          descriptionId = description.id;
        }

        const taskForUrl = settledValue(taskForUrlRead);

        const attachmentsOut: Array<{
          id: number;
          fileName: string;
          fileType: string;
          fileSize: number;
          url: string;
        }> = [];
        const failures: Array<{
          filename: string;
          source_url: string;
          error: string;
        }> = [];

        for (const [index, spec] of parsed.files.entries()) {
          const failureContext = {
            filename: spec.filename,
            source_url: input.attachments[index]?.url ?? "",
          };
          if (spec.kind !== "url") {
            failures.push({
              ...failureContext,
              error: "Chat attachment uploads only support URL-sourced files",
            });
            continue;
          }

          const fetched = fetchedByIndex[index];
          if (!fetched) {
            failures.push({
              ...failureContext,
              error: "Attachment fetch result missing",
            });
            continue;
          }

          if (
            normalizeMime(spec.contentType) !==
            normalizeMime(fetched.contentType)
          ) {
            failures.push({
              ...failureContext,
              error: `Declared content_type ${spec.contentType} does not match URL response ${fetched.contentType}`,
            });
            continue;
          }
          if (!bufferMatchesDeclaredMime(fetched.buffer, fetched.contentType)) {
            failures.push({
              ...failureContext,
              error: "Downloaded content does not match declared content type",
            });
            continue;
          }

          try {
            const url = await uploadTaskAttachmentToS3(
              fetched.buffer,
              spec.filename,
              fetched.contentType
            );

            const createArgs = {
              data: {
                fileType: fetched.contentType,
                fileSource: url,
                fileName: spec.filename,
                fileSize: String(fetched.buffer.length),
                taskId: task.id,
                ...(commentId !== null ? { commentId } : {}),
                ...(descriptionId !== null ? { descriptionId } : {}),
              },
              select: {
                id: true as const,
                fileName: true as const,
                fileType: true as const,
                fileSize: true as const,
                fileSource: true as const,
              },
            };
            const created = planLimitContext
              ? await prisma.$transaction(async (tx) => {
                  await verifyTaskAttachmentLinks(tx, [url], {
                    taskId: task.id as TaskId,
                    newlyUploadedSources: [url],
                    ...(commentId !== null ? { commentId } as { commentId: CommentId } : {}),
                  }, planLimitContext);
                  return tx.attachment.create(createArgs);
                }, { timeout: 10_000 })
              : await prisma.attachment.create(createArgs);

            attachmentsOut.push({
              id: created.id,
              fileName: created.fileName,
              fileType: created.fileType,
              fileSize: fetched.buffer.length,
              url: created.fileSource,
            });
          } catch (error) {
            if (isPlanLimitReachedError(error)) {
              if (attachmentsOut.length === 0) throw error;
              failures.push({ ...failureContext, error: error.message });
              continue;
            }
            console.error("[AI chat attachments]", error);
            failures.push({
              ...failureContext,
              error: "Failed to store attachment",
            });
          }
        }

        return sanitizeForJson({
          success: attachmentsOut.length > 0,
          partial: attachmentsOut.length > 0 && failures.length > 0,
          attached_count: attachmentsOut.length,
          failed_count: failures.length,
          attachments: attachmentsOut,
          failures,
          url: taskForUrl
            ? buildMcpTaskUrl(task.projectId, taskForUrl.uniqueIndex)
            : undefined,
        });
      }),
    }),
  };
}
