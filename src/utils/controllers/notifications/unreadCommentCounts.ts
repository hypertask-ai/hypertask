import { Prisma, type PrismaClient } from "@prisma/client";

type UnreadCommentCountDb = Pick<PrismaClient, "$queryRaw" | "comment">;

export function loadUnreadCommentCounts({
  prisma,
  readStates,
  parsedUserId,
}: {
  prisma: UnreadCommentCountDb;
  readStates: { taskId: number; lastReadAt: Date }[];
  parsedUserId: number;
}): Promise<{ taskId: number; count: number }[]> {
  if (!readStates.length) return Promise.resolve([]);
  const rsTaskIds = readStates.map((readState) => readState.taskId);
  const rsLastReadAts = readStates.map((readState) => readState.lastReadAt);
  if (typeof prisma.$queryRaw === "function") {
    return prisma.$queryRaw<{ taskId: number; count: number }[]>(Prisma.sql`
      SELECT rs."taskId", counts."cnt"::int AS "count"
      FROM unnest(${rsTaskIds}::int[], ${rsLastReadAts}::timestamptz[]) AS rs("taskId", "lastReadAt")
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::int AS "cnt"
        FROM "Comment" c
        WHERE c."taskId" = rs."taskId"
          AND c."createdAt" > rs."lastReadAt"
          AND c."activity" IS NULL
          AND (
            c."creatorId" IS NULL
            OR c."creatorId" <> ${parsedUserId}
            OR c."agentId" IS NOT NULL
          )
      ) AS counts
      WHERE counts."cnt" > 0
    `);
  }
  return prisma.comment
    .groupBy({
      by: ["taskId"],
      where: {
        AND: [
          {
            OR: readStates.map((readState) => ({
              taskId: readState.taskId,
              createdAt: { gt: readState.lastReadAt },
            })),
          },
          {
            OR: [
              { creatorId: null },
              { creatorId: { not: parsedUserId } },
              { agentId: { not: null } },
            ],
          },
        ],
        activity: { equals: Prisma.DbNull },
      },
      _count: { _all: true },
    })
    .then((rows) =>
      rows.map((row) => ({ taskId: row.taskId, count: row._count._all })),
    );
}
