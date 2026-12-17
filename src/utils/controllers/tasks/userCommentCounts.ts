import prisma from "@/lib/prisma";

export async function userCommentCountsByTaskId(taskIds: number[]): Promise<Map<number, number>> {
  if (taskIds.length === 0) return new Map();
  if (typeof prisma.$queryRaw === "function") {
    const rows = await prisma.$queryRaw<{ taskId: number; count: number }[]>`
      SELECT t."taskId", counts."cnt"::int AS "count"
      FROM unnest(${taskIds}::int[]) AS t("taskId")
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::int AS "cnt"
        FROM "Comment" c
        WHERE c."taskId" = t."taskId" AND c."creatorId" IS NOT NULL
      ) AS counts
      WHERE counts."cnt" > 0
    `;
    return new Map(rows.map((row) => [row.taskId, row.count]));
  }
  const rows = await prisma.comment.groupBy({
    by: ["taskId"],
    where: { taskId: { in: taskIds }, creatorId: { not: null } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.taskId, row._count._all]));
}
