import prisma from "@/lib/prisma";
import { inboxConfig } from "@/lib/configs/inbox.config";

const notificationGetCount = async (userId: number) => {
  try {
    if (typeof prisma.$queryRaw === "function") {
      const rows = await prisma.$queryRaw<{ all: number; unseen: boolean }[]>`
        SELECT
          COUNT(*)::int AS "all",
          COALESCE(BOOL_OR(NOT latest."seen"), false) AS "unseen"
        FROM (
          SELECT DISTINCT ON (n."taskId") n."seen"
          FROM "Notification" n
          INNER JOIN "Task" t ON t."id" = n."taskId"
          INNER JOIN "Project" p ON p."id" = t."projectId"
          WHERE n."status"::text = 'Normal'
            AND n."userId" = ${userId}
            AND n."agentId" IS NULL
            AND NOT (n."fromUserId" = ${userId} AND n."fromAgentId" IS NULL AND n."type"::text = ANY(${inboxConfig.selfTriggeredHidden}::text[]))
            AND p."status"::text = 'Normal'
            AND (t."status"::text = 'Normal' OR (t."status"::text = 'Archive' AND n."returnedFromReminders" = true))
            AND (
              NOT EXISTS (SELECT 1 FROM "Reminder" r WHERE r."taskId" = t."id" AND r."status"::text = 'Normal')
              OR n."taskId" IS NULL
            )
          ORDER BY n."taskId", n."createdAt" DESC
        ) AS latest
      `;
      const row = rows[0];
      return {
        status: 200,
        json: { all: row?.all ?? 0, unseen: row?.unseen ? 1 : 0 },
      };
    }
    const notifications = await prisma.notification.findMany({
      where: {
        status: "Normal",
        userId,
        agentId: null,
        task: { project: { status: "Normal" } },
        NOT: {
          fromUserId: userId,
          fromAgentId: null,
          type: { in: inboxConfig.selfTriggeredHidden },
        },
        AND: [
          {
            OR: [
              { task: { status: "Normal" } },
              { task: { status: "Archive" }, returnedFromReminders: true },
            ],
          },
          {
            OR: [
              {
                task: {
                  Reminders: {
                    every: {
                      status: { not: "Normal" },
                    },
                  },
                },
              },
              {
                taskId: null,
              },
            ],
          },
        ],
      },
      select: { seen: true },
      orderBy: {
        createdAt: "desc",
      },
      distinct: ["taskId"],
    });
    const unseenNotifications = notifications.find(
      (notification) => notification.seen === false,
    );

    return {
      status: 200,
      json: { all: notifications.length, unseen: unseenNotifications ? 1 : 0 },
    };
  } catch (error) {
    console.log("🚀 ~ notificationGetCount ~ error:", error);

    return {
      status: 500,
      json: { message: "Internal server error" },
    };
  }
};

export default notificationGetCount;
