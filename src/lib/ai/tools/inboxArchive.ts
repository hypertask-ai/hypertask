import type { UserId } from "@/lib/ids";
import { tool } from "ai";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireCrossMessageConfirmation } from "@/lib/ai/bulkConfirmation";
import { inboxListCoversBatch, recordPendingInboxArchive, readPendingInboxArchive } from "./inboxListReceipt";
import prisma from "@/lib/prisma";
import { broadcastInboxChange } from "@/lib/realtime/server";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";

import type { UserId } from "@/lib/ids";
import type { ToolContext } from "./context";

const inboxArchiveSchema = z.object({
  notification_ids: z.array(z.coerce.number().int().positive()).min(1).optional(),
  list_tokens: z.array(z.string().uuid()).optional(),
  confirmed: z.boolean().optional(),
});

const batchSelect = {
  id: true, taskId: true, type: true, createdAt: true, message: true,
  comment: { select: { id: true, text: true } },
  task: { select: { id: true, title: true, ticketNumber: true, projectId: true, uniqueIndex: true } },
} satisfies Prisma.NotificationSelect;

export function createInboxArchiveTool(context: ToolContext) {
  const { sendStatus, user } = context;
  return {
    hypertask_inbox_archive: tool({
      description:
        "Archive inbox notifications. When inbox_list supplies list_tokens, archive a listed batch: first call with notification_ids, list_tokens from inbox_list, and confirmed=false. Show every previewed ticket, including sibling notifications, then ask once. After the user says yes in a NEW message, call confirmed=true with notification_ids omitted to replay the exact server-saved preview; do not re-list or rematch ticket names. A changed batch is refused with a fresh preview. Report every archived ticket and the exact archived_count from the result.",
      inputSchema: inboxArchiveSchema,
      execute: withToolErrors(async (input: z.infer<typeof inboxArchiveSchema>) => {
        sendStatus("hypertask_inbox_archive");
        {
          const pending = input.confirmed ? await readPendingInboxArchive(user.id as UserId, context.confirmationSessionId) : null;
          const notificationIds = input.notification_ids ?? pending?.notification_ids;
          if (!notificationIds) return { success: false, error: "No batch is pending. List and preview the intended messages first." };
          const ids = [...new Set(notificationIds)].sort((left, right) => left - right);
          const matchesPending = pending && JSON.stringify(ids) === JSON.stringify(pending.notification_ids);
          const listTokens = input.list_tokens ?? (matchesPending ? pending.list_tokens : []);
          if (!await inboxListCoversBatch(user.id as UserId, context.confirmationSessionId, listTokens, ids)) {
            return { success: false, error: "List this exact batch again and supply its list_tokens. Nothing was archived." };
          }
          const result = await prisma.$transaction(async (tx) => {
            const scope = { type: { not: "AgentBoardAccessRequest" }, userId: user.id, agentId: context.actingAgentId, status: "Normal", archivedAt: null } satisfies Prisma.NotificationWhereInput;
            const selected = await tx.notification.findMany({
              relationLoadStrategy: "join",
              where: { ...scope, id: { in: ids } },
              select: batchSelect,
              orderBy: { id: "asc" },
            });
            if (selected.length !== ids.length) {
              return { success: false, error: "The listed batch changed. List it again. Nothing was archived." };
            }
            const taskIds = [...new Set(selected.flatMap(({ taskId }) => taskId === null ? [] : [taskId]))];
            const siblings = taskIds.length === 0 ? [] : await tx.notification.findMany({
              relationLoadStrategy: "join",
              where: { ...scope, id: { notIn: ids }, taskId: { in: taskIds } },
              select: batchSelect,
              orderBy: { id: "asc" },
            });
            const batch = [...selected, ...siblings].sort((a, b) => a.id - b.id);
            const notifications = batch.map((notification) => ({
              ...notification,
              sibling: !ids.includes(notification.id),
            }));
            const outcome = await requireCrossMessageConfirmation({
              userId: user.id,
              sessionId: context.confirmationSessionId,
              operationKey: JSON.stringify(["inbox-archive", ids, batch]),
              confirmed: input.confirmed,
              previewsIssuedThisRequest: context.bulkPreviewsIssued,
            });
            if (outcome === "preview") {
              await recordPendingInboxArchive(user.id as UserId, context.confirmationSessionId, { notification_ids: ids, list_tokens: listTokens });
              return {
                success: false,
                confirmation_required: true,
                notifications,
                notification_ids: batch.map(({ id }) => id),
                archive_count: batch.length,
                sibling_count: notifications.filter(({ sibling }) => sibling).length,
                message: "Nothing was archived. Show this entire exact batch, including siblings, and ask once. After approval in a new message, call confirmed=true with notification_ids omitted to replay this server-saved batch. Changed batches need fresh approval.",
              };
            }
            const updated = await tx.notification.updateMany({
              where: { ...scope, id: { in: batch.map(({ id }) => id) } },
              data: { status: "Archive", archivedAt: new Date() },
            });
            if (updated.count !== batch.length) throw new Error("Inbox batch changed during archive");
            return {
              success: true,
              archived_count: updated.count,
              notifications,
              sibling_count: notifications.filter(({ sibling }) => sibling).length,
            };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
          if (result.success) {
            void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId });
          }
          return sanitizeForJson(result);
        }
        if (!input.notification_ids) return { success: false, error: "notification_ids are required." };
        const notifications = await prisma.notification.findMany({
          where: { id: { in: input.notification_ids }, userId: user.id, type: { not: "AgentBoardAccessRequest" } },
          select: { taskId: true },
        });
        const taskIds = notifications
          .map((notification) => notification.taskId)
          .filter((taskId): taskId is number => taskId !== null);

        const archivedAt = new Date();
        if (taskIds.length) {
          await prisma.notification.updateMany({
            where: {
              id: { notIn: input.notification_ids },
              taskId: { in: taskIds },
              userId: user.id,
              agentId: null,
              type: { not: "AgentBoardAccessRequest" },
              status: "Normal",
            },
            data: { status: "Archive", archivedAt },
          });
        }

        const result = await prisma.notification.updateMany({
          where: { id: { in: input.notification_ids }, userId: user.id, type: { not: "AgentBoardAccessRequest" } },
          data: { status: "Archive", archivedAt },
        });

        void broadcastInboxChange(user.id as UserId, { originUserId: user.id as UserId });

        return sanitizeForJson({ success: true, archived_count: result.count });
      }),
    }),
  };
}
