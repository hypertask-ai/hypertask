import { Prisma } from "@prisma/client";
import type { TaskId } from "@/lib/ids";
import { visibleUserInboxWhere } from "@/utils/controllers/notifications/visibleInboxScope";
import { eventKeepsImportant, isQuietAgentMention } from "@/lib/inboxQuietAgents";

type QuietCandidate = {
  type: string;
  taskId: number | null;
  fromAgentId?: string | null;
  comment?: { text?: string | null } | null;
  earnedAt?: Date | string;
  createdAt: Date | string;
};

export async function markQuietAgentMentions<T extends QuietCandidate>(
  db: {
    comment: { groupBy: (args: any) => Promise<any[]> };
    notification: { findMany: (args: any) => Promise<any[]> };
    assignees?: { findMany: (args: any) => Promise<any[]> };
    $queryRaw?: (...args: any[]) => Promise<any[]>;
  },
  viewerId: number,
  rows: T[],
): Promise<T[]> {
  const agentMentions = rows.filter((row) => row.type === "Mentioned" && row.fromAgentId);
  if (agentMentions.length === 0) return rows;
  const taskIds = Array.from(
    new Set(agentMentions.flatMap((row) => (row.taskId == null ? [] : [row.taskId]))),
  );
  const own: { taskId: number; createdAt: Date | null }[] = taskIds.length
    ? typeof db.$queryRaw === "function"
      ? (await db.$queryRaw`
          SELECT t."taskId", latest."createdAt"
          FROM unnest(${taskIds}::int[]) AS t("taskId")
          CROSS JOIN LATERAL (
            SELECT c."createdAt"
            FROM "Comment" c
            WHERE c."taskId" = t."taskId"
              AND c."creatorId" = ${viewerId}
              AND c."agentId" IS NULL
              AND c."activity" IS NULL
            ORDER BY c."createdAt" DESC
            LIMIT 1
          ) AS latest
        `).map((row: { taskId: number; createdAt: Date | string }) => ({
          taskId: row.taskId,
          createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
        }))
      : (await db.comment.groupBy({
          by: ["taskId"],
          where: {
            taskId: { in: taskIds },
            creatorId: viewerId,
            agentId: null,
            activity: { equals: Prisma.DbNull },
          },
          _max: { createdAt: true },
        })).map((group) => ({
          taskId: group.taskId,
          createdAt: group._max.createdAt,
        }))
    : [];
  const answeredAt = new Map<number, number>();
  for (const entry of own) {
    if (entry.createdAt) answeredAt.set(entry.taskId, entry.createdAt.getTime());
  }
  const candidates = rows.filter((row) => isQuietAgentMention(row as T & { taskId: TaskId | null }, answeredAt));
  if (candidates.length === 0) return rows;
  const candidateTaskIds = Array.from(
    new Set(candidates.flatMap((row) => (row.taskId == null ? [] : [row.taskId]))),
  );
  const [events, assigned]: [any[], { taskId: number }[]] = await Promise.all([
    db.notification.findMany({
      where: { ...visibleUserInboxWhere(viewerId), taskId: { in: candidateTaskIds } },
      select: {
        type: true,
        taskId: true,
        fromAgentId: true,
        directReply: true,
        returnedFromReminders: true,
        createdAt: true,
        comment: { select: { text: true } },
      },
      relationLoadStrategy: "join",
    }),
    db.assignees
      ? db.assignees.findMany({
          where: { taskId: { in: candidateTaskIds }, userId: viewerId, agentId: null },
          select: { taskId: true },
        })
      : Promise.resolve([]),
  ]);
  const assignedTaskIds = new Set(assigned.map((entry) => entry.taskId));
  const loudTaskIds = new Set(
    events
      .filter(
        (event) =>
          event.taskId != null &&
          eventKeepsImportant(event, answeredAt, assignedTaskIds.has(event.taskId)),
      )
      .map((event) => event.taskId as number),
  );
  return rows.map((row) =>
    isQuietAgentMention(row as T & { taskId: TaskId | null }, answeredAt) && !(row.taskId != null && loudTaskIds.has(row.taskId))
      ? { ...row, quietImportant: true }
      : row,
  );
}
