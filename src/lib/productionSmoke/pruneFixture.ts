export type CoreSmokePruneFixture = {
  taskId: number;
  userId: number;
  agentId: string;
};

export interface CoreSmokePruneDb {
  readStatus: {
    deleteMany: (args: {
      where: { notificationId: { in: number[] } };
    }) => Promise<{ count: number }>;
  };
  notification: {
    findMany: (args: {
      where: {
        taskId: number;
        userId: number;
        fromUserId: number;
        OR: (
          | { status: "Deleted" }
          | { agentId: string; type: "AddedToFollowerInTask" }
        )[];
      };
      select: { id: true };
      take: number;
    }) => Promise<{ id: number }[]>;
    deleteMany: (args: {
      where: { id: { in: number[] } };
    }) => Promise<{ count: number }>;
  };
  comment: {
    findMany: (args: {
      where: {
        taskId: number;
        creatorId: null;
        agentId: null;
        id?: { gt: number };
      };
      select: { id: true; activity: true };
      orderBy: { id: "asc" };
      take: number;
    }) => Promise<{ id: number; activity: unknown }[]>;
    deleteMany: (args: {
      where: { id: { in: number[] } };
    }) => Promise<{ count: number }>;
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function isPrunableSmokeComment(
  activity: unknown,
  fixture: CoreSmokePruneFixture,
): boolean {
  if (!isRecord(activity) || activity.type !== "TaskAssigned") return false;
  const data = activity.data;
  if (!isRecord(data) || Number(data.fromUserId) !== fixture.userId) return false;
  return (
    (isRecord(data.toAgent) && data.toAgent.id === fixture.agentId) ||
    (isRecord(data.toUser) && Number(data.toUser.userId) === fixture.userId)
  );
}

export async function pruneCoreSmokeFixture(
  fixture: CoreSmokePruneFixture,
  db: CoreSmokePruneDb,
  options: {
    batchSize?: number;
    maxNotificationBatches?: number;
    maxCommentBatches?: number;
  } = {},
): Promise<{ deletedNotifications: number; deletedComments: number }> {
  const {
    batchSize = 2000,
    maxNotificationBatches = 10,
    maxCommentBatches = 5,
  } = options;
  let deletedNotifications = 0;
  let deletedComments = 0;

  for (let batch = 0; batch < maxNotificationBatches; batch++) {
    const rows = await db.notification.findMany({
      where: {
        taskId: fixture.taskId,
        userId: fixture.userId,
        fromUserId: fixture.userId,
        OR: [
          { status: "Deleted" },
          { agentId: fixture.agentId, type: "AddedToFollowerInTask" },
        ],
      },
      select: { id: true },
      take: batchSize,
    });
    if (rows.length === 0) break;
    const ids = rows.map((row) => row.id);
    await db.readStatus.deleteMany({
      where: { notificationId: { in: ids } },
    });
    const res = await db.notification.deleteMany({
      where: { id: { in: ids } },
    });
    deletedNotifications += res.count;
    if (rows.length < batchSize) break;
  }

  let cursorId: number | undefined;
  for (let batch = 0; batch < maxCommentBatches; batch++) {
    const rows = await db.comment.findMany({
      where: {
        taskId: fixture.taskId,
        creatorId: null,
        agentId: null,
        ...(cursorId !== undefined ? { id: { gt: cursorId } } : {}),
      },
      select: { id: true, activity: true },
      orderBy: { id: "asc" },
      take: batchSize,
    });
    if (rows.length === 0) break;
    cursorId = rows[rows.length - 1].id;
    const matchedIds = rows
      .filter((row) => isPrunableSmokeComment(row.activity, fixture))
      .map((row) => row.id);
    if (matchedIds.length > 0) {
      const res = await db.comment.deleteMany({
        where: { id: { in: matchedIds } },
      });
      deletedComments += res.count;
    }
    if (rows.length < batchSize) break;
  }

  return { deletedNotifications, deletedComments };
}
