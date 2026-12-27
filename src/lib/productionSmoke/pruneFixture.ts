import type { AgentId, TaskId, UserId } from "@/lib/ids";

export type CoreSmokePruneFixture = { taskId: TaskId | number; userId: UserId | number; agentId: AgentId | string };
type CountResult = Promise<{ count: number }>;
type Row = { id: number };
type PruneOptions = { batchSize?: number; maxNotificationBatches?: number; maxCommentBatches?: number };
type NotificationWhere = {
  taskId: TaskId | number; userId: UserId | number; fromUserId: UserId | number;
  OR: ({ status: "Deleted" } | { agentId: AgentId | string; type: "AddedToFollowerInTask" })[];
};
type CommentWhere = { taskId: TaskId | number; creatorId: null; agentId: null; id?: { gt: number } };
export interface CoreSmokePruneDb {
  readStatus: { deleteMany: (args: { where: { notificationId: { in: number[] } } }) => CountResult };
  notification: {
    findMany: (args: { where: NotificationWhere; select: { id: true }; take: number }) => Promise<Row[]>;
    deleteMany: (args: { where: { id: { in: number[] } } }) => CountResult;
  };
  comment: {
    findMany: (args: { where: CommentWhere; select: { id: true; activity: true }; orderBy: { id: "asc" }; take: number }) =>
      Promise<(Row & { activity: unknown })[]>;
    deleteMany: (args: { where: { id: { in: number[] } } }) => CountResult;
  };
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export function isPrunableSmokeComment(activity: unknown, fixture: CoreSmokePruneFixture): boolean {
  if (!isRecord(activity) || (activity.type !== "TaskAssigned" && activity.type !== "TaskMove")) return false;
  const { data } = activity;
  if (!isRecord(data) || Number(data.fromUserId) !== fixture.userId) return false;
  if (activity.type === "TaskMove") return true;
  const { toAgent, toUser } = data;
  return (isRecord(toAgent) && toAgent.id === fixture.agentId) ||
    (isRecord(toUser) && Number(toUser.userId) === fixture.userId);
}
export async function pruneCoreSmokeFixture(
  fixture: CoreSmokePruneFixture, db: CoreSmokePruneDb, options: PruneOptions = {},
): Promise<{ deletedNotifications: number; deletedComments: number }> {
  const { batchSize = 2000, maxNotificationBatches = 10, maxCommentBatches = 5 } = options;
  let deletedNotifications = 0;
  let deletedComments = 0;
  for (let batch = 0; batch < maxNotificationBatches; batch++) {
    const rows = await db.notification.findMany({
      where: { taskId: fixture.taskId, userId: fixture.userId, fromUserId: fixture.userId,
        OR: [{ status: "Deleted" }, { agentId: fixture.agentId, type: "AddedToFollowerInTask" }] },
      select: { id: true }, take: batchSize,
    });
    if (rows.length === 0) break;
    const ids = rows.map(({ id }) => id);
    await db.readStatus.deleteMany({ where: { notificationId: { in: ids } } });
    deletedNotifications += (await db.notification.deleteMany({ where: { id: { in: ids } } })).count;
    if (rows.length < batchSize) break;
  }
  let cursorId: number | undefined;
  for (let batch = 0; batch < maxCommentBatches; batch++) {
    const rows = await db.comment.findMany({
      where: { taskId: fixture.taskId, creatorId: null, agentId: null,
        ...(cursorId === undefined ? {} : { id: { gt: cursorId } }) },
      select: { id: true, activity: true }, orderBy: { id: "asc" }, take: batchSize,
    });
    if (rows.length === 0) break;
    cursorId = rows[rows.length - 1].id;
    const ids = rows.filter(({ activity }) => isPrunableSmokeComment(activity, fixture)).map(({ id }) => id);
    if (ids.length > 0) deletedComments += (await db.comment.deleteMany({ where: { id: { in: ids } } })).count;
    if (rows.length < batchSize) break;
  }
  return { deletedNotifications, deletedComments };
}
