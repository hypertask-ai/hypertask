import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { ArchiveBoardScope } from "@/store";

export const ARCHIVED_TASKS_PAGE_SIZE = 50;

const archivedTasksOrderBy: Prisma.TaskOrderByWithRelationInput[] = [
  { archivedAt: { sort: "desc", nulls: "last" } },
  { id: "desc" },
];

const getArchivedTasksWhere = (
  userId: number,
  projectId?: number | null,
  boardScope: ArchiveBoardScope = "active",
  q?: string
): Prisma.TaskWhereInput => ({
  ...(projectId ? { projectId } : {}),
  ...(q?.trim()
    ? {
        title: {
          contains: q.trim().toLowerCase(),
          mode: "insensitive",
        },
      }
    : {}),
  project: {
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
  },
  status: "Archive",
});

const archivedTaskSelect = {
  id: true,
  uniqueIndex: true,
  title: true,
  status: true,
  archivedAt: true,
  projectId: true,
  project: {
    select: {
      id: true,
      name: true,
      title: true,
    },
  },
} satisfies Prisma.TaskSelect;

const tasksGetArchivedTasks = async (
  userId: number,
  cursor?: number | null,
  projectId?: number | null,
  boardScope: ArchiveBoardScope = "active",
  q?: string
) => {
        try {
            const tasks = await prisma.task.findMany({
                take: ARCHIVED_TASKS_PAGE_SIZE,
                ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
                where: getArchivedTasksWhere(userId, projectId, boardScope, q),
                select: archivedTaskSelect,
                orderBy: archivedTasksOrderBy,
                relationLoadStrategy: "join",
            })
            
                return ({
                    status:200,
                    json:tasks
                })
        } catch (error) {
            console.log(error);
            return ({
                status:300,
                json:{message:"No Response", error:error}
            })
        }
    
};

export const tasksGetArchivedTasksMeta = async (
  userId: number,
  projectId?: number | null,
  boardScope: ArchiveBoardScope = "active"
) => {
  try {
    if (typeof prisma.$queryRaw === "function") {
      const boardScopeSql =
        boardScope === "all"
          ? Prisma.sql`AND p.status <> 'Deleted'::"Status"`
          : boardScope === "active"
            ? Prisma.sql`AND p.status = 'Normal'::"Status"`
            : Prisma.sql`AND p.status = 'Archive'::"Status"`;
      const rows = await prisma.$queryRaw<Array<{ projectId: number; name: string | null; count: number }>>(Prisma.sql`
        SELECT
          p.id AS "projectId",
          COALESCE(p.title, p.name) AS name,
          COUNT(*)::int AS count
        FROM "Task" t
        INNER JOIN "Project" p ON p.id = t."projectId"
        WHERE t.status = 'Archive'::"Status"
          ${projectId ? Prisma.sql`AND t."projectId" = ${projectId}` : Prisma.empty}
          ${boardScopeSql}
          AND (
            p."ownerId" = ${userId}
            OR EXISTS (
              SELECT 1 FROM "Member" m
              WHERE m."projectId" = p.id AND m."userId" = ${userId} AND m."agentId" IS NULL
            )
          )
        GROUP BY p.id, p.title, p.name
      `);
      const byProject = rows
        .map((row) => ({
          projectId: Number(row.projectId),
          name: row.name ?? `Project ${Number(row.projectId)}`,
          count: Number(row.count),
        }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      const total = byProject.reduce((sum, item) => sum + item.count, 0);
      return { status: 200, json: { total, byProject } };
    }

    const where = getArchivedTasksWhere(userId, projectId, boardScope);
    const grouped = await prisma.task.groupBy({
      by: ["projectId"],
      where,
      _count: { _all: true },
    });
    const projectIds = grouped.map((row) => row.projectId);
    const projects = projectIds.length
      ? await prisma.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, name: true, title: true },
        })
      : [];
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const byProject = grouped
      .map((row) => {
        const project = projectById.get(row.projectId);
        return {
          projectId: row.projectId,
          name: project?.title ?? project?.name ?? `Project ${row.projectId}`,
          count: row._count._all ?? 0,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const total = grouped.reduce((sum, row) => sum + (row._count._all ?? 0), 0);

    return {
      status: 200,
      json: { total, byProject },
    };
  } catch (error) {
    console.log(error);
    return {
      status: 300,
      json: { message: "No Response", error },
    };
  }
};

export default tasksGetArchivedTasks;
