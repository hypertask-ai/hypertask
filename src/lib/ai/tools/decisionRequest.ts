import { enforceAgentWriting } from "@/lib/agents/writingEnforcement";
import { tool } from "ai";
import { z } from "zod";
import { validateTaskIdentifier, findTaskByIdentifier } from "@/lib/mcp/tasks/resolveTask";
import prisma from "@/lib/prisma";
import { DecisionRequestStatus } from "@prisma/client";
import { escapeHtml } from "@/utils/helperFunctions/escapeHtml";
import { createCommentService } from "@/utils/controllers/comments/createCommentService";
import { sanitizeRichHtml } from "@/utils/helperFunctions/sanitizeRichHtml";
import { TOOL_TASK_ID_DESCRIPTION } from "@/lib/ai/tools/constants";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";

export function createDecisionRequestTool(context: ToolContext) {
  const { sendStatus, user, actingAgentId } = context;
  return {
    hypertask_decision_request: tool({
      description:
        "Create a durable request for a human decision on a task, with 2-10 distinct options.",
      inputSchema: z.object({
        task_id: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe(TOOL_TASK_ID_DESCRIPTION),
        ticket_number: z.string().trim().min(1).optional(),
        unique_index: z.coerce.number().int().positive().optional(),
        project_id: z.coerce.number().int().positive().optional(),
        question: z.string().min(1).max(2000),
        options: z.array(z.string().min(1).max(200)).min(2).max(10),
      }),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_decision_request");
        const identifierValidation = validateTaskIdentifier({
          task_id: input.task_id,
          ticket_number: input.ticket_number,
          project_id: input.project_id,
          unique_index: input.unique_index,
        });
        if (!identifierValidation.valid) {
          return { success: false, error: identifierValidation.error };
        }

        const question = input.question.trim();
        const options = input.options.map((option: string) => option.trim());
        if (!question) {
          return { success: false, error: "question is required" };
        }
        if (options.some((option: string) => !option)) {
          return {
            success: false,
            error: "each option must be a non-empty string",
          };
        }
        if (new Set(options).size !== options.length) {
          return { success: false, error: "options must not contain duplicates" };
        }

        const settledValue = <T,>(result: PromiseSettledResult<T>): T => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        };
        const [taskRead, currentUserRead] = await Promise.allSettled([
          findTaskByIdentifier(user, {
            task_id: input.task_id,
            ticket_number: input.ticket_number,
            project_id: input.project_id,
            unique_index: input.unique_index,
          }),
          (async () => prisma.user.findUnique({
            where: { id: user.id },
            select: { id: true, email: true, displayName: true, photoURL: true },
          }))(),
        ]);
        const task = settledValue(taskRead);
        if (!task) {
          return { success: false, error: "Task not found or access denied" };
        }

        const optionItems = options
          .map((option: string) => `<li>${escapeHtml(option)}</li>`)
          .join("");
        const commentText = sanitizeRichHtml(
          `<p><strong>Decision needed:</strong> ${escapeHtml(question)}</p>` +
          `<ol>${optionItems}</ol>` +
          "<p>Reply with your choice.</p>"
        );
        const [taskOwnerRead, writingCheckRead] = await Promise.allSettled([
          prisma.task.findUnique({
            where: { id: task.id },
            select: { userId: true },
          }),
          (async () => enforceAgentWriting(user.id, actingAgentId, { text: commentText }))(),
        ]);
        const taskOwner = settledValue(taskOwnerRead);
        const currentUser = settledValue(currentUserRead);
        if (!taskOwner || !currentUser) {
          return { success: false, error: "Task not found or access denied" };
        }
        settledValue(writingCheckRead);
        const decisionRequest = await prisma.decisionRequest.create({
          data: {
            taskId: task.id,
            question,
            options,
            status: DecisionRequestStatus.Pending,
            createdById: user.id,
            agentId: actingAgentId,
          },
        });
        const comment = await createCommentService({
          text: commentText,
          kind: "question",
          creatorId: user.id,
          taskId: task.id,
          ownerId: taskOwner.userId,
          currentUser,
          agentId: actingAgentId,
        });
        const savedDecisionRequest = await prisma.decisionRequest.update({
          where: { id: decisionRequest.id },
          data: { commentId: comment.id },
        });

        return sanitizeForJson({
          success: true,
          decision_request: {
            id: savedDecisionRequest.id,
            taskId: savedDecisionRequest.taskId,
            question: savedDecisionRequest.question,
            options: savedDecisionRequest.options,
            status: savedDecisionRequest.status.toLowerCase(),
            answer: savedDecisionRequest.answer,
            answerNote: savedDecisionRequest.answerNote,
            createdAt: savedDecisionRequest.createdAt,
            answeredAt: savedDecisionRequest.answeredAt,
            commentId: savedDecisionRequest.commentId,
          },
          comment_id: comment.id,
        });
      }),
    }),
  };
}
