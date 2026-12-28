import { tool } from "ai";
import { z } from "zod";
import { getStructuredInboxForAgent } from "@/utils/controllers/notifications/getStructuredInboxForAgent";
import { isNotificationInHeartbeatWindow } from "@/lib/nativeAgent/heartbeatTurnEnvelope";
import { buildCollectionMetadata } from "@/app/api/ai/chat/stream/bulkTools";
import { Prisma, type Task } from "@prisma/client";
import prisma from "@/lib/prisma";
import notificationGetAll, { notificationInboxInclude } from "@/utils/controllers/notifications/getAll";
import { recordInboxList, recordInboxCursor, readInboxCursor, recordInboxContinuation, readInboxContinuation } from "./inboxListReceipt";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";

import type { UserId } from "@/lib/ids";
import type { ToolContext } from "./context";

type InboxToolRow = {
  id: number | string;
  type?: string;
  seen?: boolean;
  createdAt?: Date | string;
  message?: string | null;
  reaction?: { emoji?: string } | null;
  notification_invite?: { inviteURL?: string | null } | null;
  computedSplit?: string;
  agentOnlyTypes?: string[];
  task?: (Pick<Task, "id" | "title" | "projectId" | "uniqueIndex"> & { ticketNumber?: Task["ticketNumber"]; section?: unknown; waitingOnUserId?: number | null }) | null;
  comment?: { text?: string | null } | null;
  fromUser?: { displayName?: string | null } | null;
  fromAgent?: { displayName?: string | null } | null;
};

export function createInboxListTool(context: ToolContext) {
  const { sendStatus, actingAgentId, user, heartbeatTurn } = context;
  return {
    hypertask_inbox_list: tool({
      description:
        "Read inbox notifications without confirmation. Use continue=true for the next active-inbox page, including across user messages; the server remembers the cursor. Within a turn, next_cursor can also be passed unchanged as cursor. Continue until next_cursor is null, even if earlier items were archived. Request limit=500 for large passes. Keep each returned list_token to archive only listed IDs. Use next_offset for archived history. If paging metadata is absent, this account uses the legacy first-page read. Set archived=true for archived items.",
      inputSchema: z.object({
        limit: z.coerce.number().int().min(1).max(500).default(50),
        offset: z.coerce.number().int().min(0).default(0),
        continue: z.boolean().default(false),
        cursor: z.object({ token: z.string().uuid(), offset: z.number().int().min(0) }).optional(),
        archived: z.boolean().default(false),
      }),
      execute: async (input) => {
        sendStatus("hypertask_inbox_list");
        const limit = input.limit;
        const cursor = (input.continue) && !input.archived
          ? await readInboxContinuation(user.id as UserId, context.confirmationSessionId)
          : input.cursor;
        if ((input.continue) && !input.archived) {
          if (cursor === undefined) return { success: false, error: "Inbox continuation expired. Start a fresh read." };
          if (cursor === null) return { success: true, user_notifications: [], next_cursor: null, next_offset: null, message: "The previous inbox scan reached its end." };
        }
        const offset = (cursor?.offset ?? input.offset);
        const cursorIds = (cursor)
          ? await readInboxCursor(user.id as UserId, context.confirmationSessionId, cursor.token)
          : undefined;
        if (cursorIds === null) return { success: false, error: "Inbox cursor expired. Start a fresh read." };
        const pageResult = async (total: number, rows: InboxToolRow[]) => {
          const ids = cursorIds ?? rows.map(({ id }) => Number(id));
          const cursorToken = (!input.archived)
            ? cursor?.token ?? await recordInboxCursor(user.id as UserId, context.confirmationSessionId, ids)
            : undefined;
          const byId = new Map(rows.map((row) => [Number(row.id), row]));
          const notifications = cursorToken
            ? ids.slice(offset, offset + limit).flatMap((id) => { const row = byId.get(id); return row ? [row] : []; })
            : rows;
          const pageTotal = cursorToken ? ids.length : total;
          const nextOffset = offset + (cursorToken ? limit : notifications.length);
          const nextCursor = cursorToken && nextOffset < pageTotal ? { token: cursorToken, offset: nextOffset } : null;
          if (!input.archived) await recordInboxContinuation(user.id as UserId, context.confirmationSessionId, nextCursor);
          return sanitizeForJson({
            success: true,
            user_notifications: notifications.map((notification) => ({
              id: Number(notification.id),
              type: notification.type,
              seen: notification.seen,
              createdAt: notification.createdAt,
              message: notification.message,
              reaction: notification.reaction,
              notification_invite: notification.notification_invite,
              computedSplit: notification.computedSplit,
              agentOnlyTypes: notification.agentOnlyTypes,
              task: notification.task ? {
                id: notification.task.id,
                title: notification.task.title,
                ticketNumber: notification.task.ticketNumber,
                projectId: notification.task.projectId,
                uniqueIndex: notification.task.uniqueIndex,
                section: notification.task.section,
                waitingOnUserId: notification.task.waitingOnUserId,
              } : null,
              comment_text: notification.comment?.text?.slice(0, 500),
              comment_truncated: (notification.comment?.text?.length ?? 0) > 500,
              from_user: notification.fromUser?.displayName,
              from_agent: notification.fromAgent?.displayName,
            })),
            ...buildCollectionMetadata(total, notifications.length),
            ...({
              offset,
              snapshot_total: pageTotal,
              next_offset: nextOffset < pageTotal ? nextOffset : null,
              next_cursor: nextCursor,
              list_token: input.archived ? null : await recordInboxList(user.id as UserId, context.confirmationSessionId, notifications.map(({ id }) => Number(id)).filter((id) => id > 0)),
            }),
          });
        };
        if (actingAgentId) {
          if (input.archived) {
            return {
              success: false,
              error: "Archived inbox items are not available to agents.",
            };
          }
          const agentInbox = await getStructuredInboxForAgent({
            userId: user.id,
            agentId: actingAgentId,
            ...(heartbeatTurn
              ? {
                window: {
                  after: heartbeatTurn.previousHeartbeatAt
                    ? new Date(heartbeatTurn.previousHeartbeatAt)
                    : null,
                  through: new Date(heartbeatTurn.scanWatermark),
                },
              }
              : {}),
          });
          if (!agentInbox.ok) {
            return { success: false, error: "Failed to load agent inbox" };
          }
          const boundedNotifications = heartbeatTurn
            ? agentInbox.notifications.filter((notification) =>
              isNotificationInHeartbeatWindow(
                notification.createdAt,
                heartbeatTurn.previousHeartbeatAt,
                heartbeatTurn.scanWatermark,
              )
            )
            : agentInbox.notifications;
          return pageResult(boundedNotifications.length, boundedNotifications);
        }
        if (input.archived) {
          const where: Prisma.NotificationWhereInput = {
            userId: user.id,
            agentId: null,
            archivedAt: { not: null },
            status: { not: "Deleted" },
          };
          const [total, notifications] = await Promise.all([
            prisma.notification.count({ where }),
            prisma.notification.findMany({
              include: notificationInboxInclude(user.id),
              relationLoadStrategy: "join",
              where,
              orderBy: [{ archivedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
              take: limit,
              skip: offset,
            }),
          ]);

          return pageResult(total, notifications);
        }

        const { status, json } = await notificationGetAll(user.id.toString(), { withCachedDescription: false });
        if (status !== 200 || !json || typeof json !== "object") {
          return { success: false, error: "Failed to load inbox" };
        }
        const notifications = "notifications" in json ? json.notifications : [];
        return pageResult(notifications.length, notifications);
      },
    }),
  };
}
