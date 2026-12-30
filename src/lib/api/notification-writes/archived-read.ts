import { z } from "zod";
import { taskWriteRoute, type TaskWriteRoute } from "@/lib/api/task-writes/route";
import { taskReadQuery } from "@/lib/api/task-writes/read-query";
import { notificationWriteJson } from "./response";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { notificationInboxInclude } from "@/utils/controllers/notifications/getAll";
import type { ArchiveBoardScope } from "@/store";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import type { ProjectId, UserId } from "@/lib/ids";

const ARCHIVED_INBOX_PAGE_SIZE = 50;

const archivedInboxOrderBy: Prisma.NotificationOrderByWithRelationInput[] = [
  { archivedAt: { sort: "desc", nulls: "last" } },
  { id: "desc" },
];

const parseOptionalInt = (value: string | string[] | undefined) => {
  const parsed = parseInt(Array.isArray(value) ? value[0] : value ?? "");
  return Number.isFinite(parsed) ? parsed : undefined;
};

const parseOptionalQuery = (value: string | string[] | undefined) => {
  const query = (Array.isArray(value) ? value[0] : value)?.trim();
  return query || undefined;
};

const parseBoardScope = (value: string | string[] | undefined): ArchiveBoardScope => {
  const scope = Array.isArray(value) ? value[0] : value;
  return scope === "active" || scope === "archived" || scope === "all"
    ? scope
    : "active";
};

const boardScopeStatusSql = (boardScope: ArchiveBoardScope) => {
  if (boardScope === "all") return Prisma.sql`AND p.status <> 'Deleted'::"Status"`;
  if (boardScope === "active") {
    return Prisma.sql`AND p.status = 'Normal'::"Status"`;
  }
  return Prisma.sql`AND p.status = 'Archive'::"Status"`;
};

const archivedInboxProjectWhere = (
  userId: UserId,
  boardScope: ArchiveBoardScope
): Prisma.ProjectWhereInput => ({
  ...(boardScope === "all"
    ? {}
    : { status: boardScope === "active" ? "Normal" : "Archive" }),
  OR: [
    { ownerId: userId },
    {
      members: {
        some: {
          userId,
          agentId: null,
        },
      },
    },
  ],
});

const getArchivedInboxWhere = (
  userId: UserId,
  projectId?: ProjectId | null,
  boardScope: ArchiveBoardScope = "active",
  q?: string
): Prisma.NotificationWhereInput => ({
  userId,
  status: "Archive",
  agentId: null,
  task: {
    project: archivedInboxProjectWhere(userId, boardScope),
    ...(projectId ? { projectId } : {}),
    ...(q?.trim()
      ? {
          title: {
            contains: q.trim().toLowerCase(),
            mode: "insensitive",
          },
        }
      : {}),
    Reminders: {
      every: {
        status: { not: "Normal" },
      },
    },
  },
});

const getArchivedInboxMeta = async (
  userId: UserId,
  projectId?: ProjectId | null,
  boardScope: ArchiveBoardScope = "active"
) => {
  if (typeof prisma.$queryRaw === "function") {
    const rows = await prisma.$queryRaw<Array<{ projectId: ProjectId; name: string | null; count: number }>>(Prisma.sql`
      SELECT
        p.id AS "projectId",
        COALESCE(p.title, p.name) AS name,
        COUNT(DISTINCT (n."type", n."taskId"))::int AS count
      FROM "Notification" n
      INNER JOIN "Task" t ON t.id = n."taskId"
      INNER JOIN "Project" p ON p.id = t."projectId"
      WHERE n."userId" = ${userId}
        AND n.status = 'Archive'::"Status"
        AND n."agentId" IS NULL
        AND n."taskId" IS NOT NULL
        AND t.status <> 'Deleted'::"Status"
        ${boardScopeStatusSql(boardScope)}
        AND (
          p."ownerId" = ${userId}
          OR EXISTS (
            SELECT 1 FROM "Member" m
            WHERE m."projectId" = p.id AND m."userId" = ${userId} AND m."agentId" IS NULL
          )
        )
        ${projectId ? Prisma.sql`AND t."projectId" = ${projectId}` : Prisma.empty}
        AND NOT EXISTS (
          SELECT 1 FROM "Reminder" r
          WHERE r."taskId" = t.id AND r.status = 'Normal'::"Status"
        )
      GROUP BY p.id, p.title, p.name
    `);
    const byProject = rows
      .map((row) => ({
        projectId: Number(row.projectId) as ProjectId,
        name: row.name ?? `Project ${Number(row.projectId)}`,
        count: Number(row.count),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const total = byProject.reduce((sum, item) => sum + item.count, 0);
    return { total, byProject };
  }

  const pairs = await prisma.notification.groupBy({
    by: ["type", "taskId"],
    where: getArchivedInboxWhere(userId, projectId, boardScope),
  });

  const pairsPerTask = new Map<number, number>();
  for (const pair of pairs) {
    if (pair.taskId == null) continue;
    pairsPerTask.set(pair.taskId, (pairsPerTask.get(pair.taskId) ?? 0) + 1);
  }
  const tasks = pairsPerTask.size
    ? await prisma.task.findMany({
        relationLoadStrategy: "join",
        where: {
          id: { in: Array.from(pairsPerTask.keys()) },
          project: archivedInboxProjectWhere(userId, boardScope),
        },
        select: {
          id: true,
          projectId: true,
          project: { select: { id: true, name: true, title: true } },
        },
      })
    : [];

  const byProject = new Map<
    number,
    { projectId: ProjectId; name: string; count: number }
  >();
  let total = 0;
  for (const task of tasks) {
    const pid = task.projectId as ProjectId;
    const count = pairsPerTask.get(task.id) ?? 0;
    total += count;
    const existing = byProject.get(pid);
    if (existing) {
      existing.count += count;
      continue;
    }
    const project = task.project;
    byProject.set(pid, {
      projectId: pid,
      name: project?.title ?? project?.name ?? `Project ${pid}`,
      count,
    });
  }

  return {
    total,
    byProject: Array.from(byProject.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    ),
  };
};

const getRoute = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Invalid request",
  allowNullBody: true,
  operation: async (body, session) => {
    const userId = session.userId as UserId;
    const {cursor, mode, projectId, boardScope: rawBoardScope, q} = body
    const parsedCursor = parseOptionalInt(cursor);
    const parsedProjectId = parseOptionalInt(projectId) as ProjectId | undefined;
    const boardScope = parseBoardScope(rawBoardScope);
    const parsedQuery = parseOptionalQuery(q);

    if (mode === "meta") {
      const meta = await getArchivedInboxMeta(
        userId,
        parsedProjectId,
        boardScope
      );
      return notificationWriteJson(meta, 200);
    }

    if (typeof prisma.$queryRaw === "function" && !parsedCursor && !parsedQuery) {
      const idRows = await prisma.$queryRaw<Array<{ id: number }>>(Prisma.sql`
        SELECT id
        FROM (
          SELECT DISTINCT ON (n."type", n."taskId")
            n.id,
            n."archivedAt"
          FROM "Notification" n
          INNER JOIN "Task" t ON t.id = n."taskId"
          INNER JOIN "Project" p ON p.id = t."projectId"
          WHERE n."userId" = ${userId}
            AND n.status = 'Archive'::"Status"
            AND n."agentId" IS NULL
            AND n."taskId" IS NOT NULL
            AND t.status <> 'Deleted'::"Status"
            ${boardScopeStatusSql(boardScope)}
            AND (
              p."ownerId" = ${userId}
              OR EXISTS (
                SELECT 1 FROM "Member" m
                WHERE m."projectId" = p.id AND m."userId" = ${userId} AND m."agentId" IS NULL
              )
            )
            ${parsedProjectId ? Prisma.sql`AND t."projectId" = ${parsedProjectId}` : Prisma.empty}
            AND NOT EXISTS (
              SELECT 1 FROM "Reminder" r
              WHERE r."taskId" = t.id AND r.status = 'Normal'::"Status"
            )
          ORDER BY n."type", n."taskId", n."archivedAt" DESC NULLS LAST, n.id DESC
        ) deduped
        ORDER BY deduped."archivedAt" DESC NULLS LAST, deduped.id DESC
        LIMIT ${ARCHIVED_INBOX_PAGE_SIZE}
      `);
      const ids = idRows.map((row) => Number(row.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
      if (ids.length === 0) return notificationWriteJson([], 200);
      const notificationsToReturn = await prisma.notification.findMany({
        relationLoadStrategy: "join",
        where: { id: { in: ids } },
        orderBy: archivedInboxOrderBy,
        include: notificationInboxInclude(userId),
      });
      return notificationWriteJson(notificationsToReturn, 200);
    }

    const notificationsToReturn = await prisma.notification.findMany({
      relationLoadStrategy: "join",
      take: ARCHIVED_INBOX_PAGE_SIZE,
      ...(parsedCursor ? { cursor: { id: parsedCursor }, skip: 1 } : {}),
      distinct: ["type", "taskId"],
      orderBy: archivedInboxOrderBy,
      include: notificationInboxInclude(userId),
      where: getArchivedInboxWhere(
        userId,
        parsedProjectId,
        boardScope,
        parsedQuery
      ),
    });

    return notificationWriteJson(notificationsToReturn, 200)
  },
});

export const GET: TaskWriteRoute = async (request, authenticatedSession) => {
  try {
    const session = authenticatedSession ?? await getSessionUser(request.headers);
    if (!session) return notificationWriteJson({ message: "Unauthorized" }, 401);
    const body = taskReadQuery(request);
    return await getRoute({ ...request, headers: request.headers, json: async () => body }, session);
  } catch (error) {
    console.error(error);
    return notificationWriteJson(error, 500);
  }
};
