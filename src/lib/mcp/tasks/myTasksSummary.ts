import type { UserId, AgentId, ProjectId } from '@/lib/ids';
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { buildMcpTaskUrl } from "@/lib/mcp/boards/links";
import { columnRole } from "@/lib/mcp/boards/columnRole";

export const MY_TASKS_MAX_LIMIT = 100;
export const MY_TASKS_DEFAULT_LIMIT = 50;

const doneNameFallback = (title: string) => columnRole(title) === "done";

export interface MyTasksSummaryOptions {
  userId: UserId | number;
  agentId?: AgentId | string | null;
  teamScope?: AgentTokenTeamScope | null;
  projectId?: ProjectId | number | null;
  overdueOnly?: boolean;
  includeTasks?: boolean;
  limit?: number;
  now?: Date;
  db?: typeof prisma;
}

export interface MyTasksSummaryBoard {
  project_id: number;
  board: string;
  total: number;
  overdue: number;
  tasks?: Array<{
    task_id: number;
    ticket_number: string | null;
    title: string;
    section: string | null;
    due_date: string | null;
    priority: string | null;
    overdue: boolean;
    url: string;
  }>;
}

export interface MyTasksSummary {
  total: number;
  overdue_total: number;
  board_count: number;
  returned: number;
  truncated: boolean;
  boards: MyTasksSummaryBoard[];
}

export async function getMyTasksSummary({
  userId,
  agentId = null,
  teamScope,
  projectId = null,
  overdueOnly = false,
  includeTasks = true,
  limit = MY_TASKS_DEFAULT_LIMIT,
  now = new Date(),
  db = prisma,
}: MyTasksSummaryOptions): Promise<
  { success: true } & MyTasksSummary | { success: false; error: string }
> {
  const projects = await db.project.findMany({
    where: { status: "Normal", ...getProjectWhere(userId, agentId, teamScope) },
    select: { id: true, title: true, name: true },
  });

  if (projectId && !projects.some((project) => project.id === projectId)) {
    return { success: false, error: "Project not found or access denied" };
  }

  const scopedProjects = projectId
    ? projects.filter((project) => project.id === projectId)
    : projects;
  const projectIds = scopedProjects.map((project) => project.id);

  const empty = {
    success: true as const,
    total: 0,
    overdue_total: 0,
    board_count: 0,
    returned: 0,
    truncated: false,
    boards: [],
  };
  if (projectIds.length === 0) return empty;

  const sections = await db.section.findMany({
    where: { projectId: { in: projectIds }, deleted: false },
    select: { projectId: true, section_title: true, isDone: true },
  });
  const doneByProject = new Map<number, string[]>();
  for (const section of sections) {
    if (!(section.isDone ?? doneNameFallback(section.section_title))) continue;
    const titles = doneByProject.get(section.projectId) ?? [];
    titles.push(section.section_title);
    doneByProject.set(section.projectId, titles);
  }
  const inDoneColumn: Prisma.TaskWhereInput[] = [];
  for (const [id, titles] of doneByProject) {
    inDoneColumn.push({ projectId: id, section: { in: titles } });
  }

  const overdueClause: Prisma.TaskWhereInput = {
    dueDate: { lt: now },
    ...(inDoneColumn.length ? { NOT: { OR: inDoneColumn } } : {}),
  };
  const where: Prisma.TaskWhereInput = {
    projectId: { in: projectIds },
    status: "Normal",
    deletedAt: null,
    assignees: { some: { userId, agentId: null } },
    ...(overdueOnly ? overdueClause : {}),
  };

  const capped = Math.min(Math.max(limit, 1), MY_TASKS_MAX_LIMIT);
  const findRows = () => includeTasks
    ? db.task.findMany({
        where,
        select: {
          id: true,
          title: true,
          ticketNumber: true,
          section: true,
          dueDate: true,
          uniqueIndex: true,
          projectId: true,
          priority: { select: { Priority_Value: true } },
        },
        orderBy: [
          { dueDate: { sort: "asc", nulls: "last" } },
          { updatedAt: "desc" },
        ],
        take: capped,
        relationLoadStrategy: "join",
      })
    : Promise.resolve([]);
  const doneChecks = [...doneByProject].map(([doneProjectId, titles]) =>
    Prisma.sql`(t."projectId" = ${doneProjectId} AND t."section" IS NOT NULL AND t."section" = ANY(${titles}::text[]))`
  );
  const overdueSql = doneChecks.length > 0
    ? Prisma.sql`t."dueDate" < ${now} AND NOT (${Prisma.join(doneChecks, " OR ")})`
    : Prisma.sql`t."dueDate" < ${now}`;
  const aggregates = typeof db.$queryRaw === "function"
    ? await (async () => {
        const [rawRows, rows] = await Promise.all([
          db.$queryRaw<Array<{ projectId: ProjectId | number; total: number; overdue: number }>>(Prisma.sql`
            SELECT
              t."projectId" AS "projectId",
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ${overdueSql})::int AS overdue
            FROM "Task" t
            WHERE t."projectId" = ANY(${projectIds}::int[])
              AND t."status" = 'Normal'::"Status"
              AND t."deletedAt" IS NULL
              AND EXISTS (
                SELECT 1 FROM "Assignees" a
                WHERE a."taskId" = t.id AND a."userId" = ${userId} AND a."agentId" IS NULL
              )
              ${overdueOnly ? Prisma.sql`AND ${overdueSql}` : Prisma.empty}
            GROUP BY t."projectId"
          `),
          findRows(),
        ]);
        return {
          totalByProject: new Map(rawRows.map((row) => [Number(row.projectId), Number(row.total)])),
          overdueByProject: new Map(rawRows.map((row) => [Number(row.projectId), Number(row.overdue)])),
          total: rawRows.reduce((sum, row) => sum + Number(row.total), 0),
          overdueTotal: rawRows.reduce((sum, row) => sum + Number(row.overdue), 0),
          rows,
        };
      })()
    : await (async () => {
        if (overdueOnly) {
          const [totals, rows] = await Promise.all([
            db.task.groupBy({
              by: ["projectId"],
              where,
              _count: { _all: true },
            }),
            findRows(),
          ]);
          const totalByProject = new Map(totals.map((row) => [row.projectId, row._count._all]));
          const total = totals.reduce((sum, row) => sum + row._count._all, 0);
          return {
            totalByProject,
            overdueByProject: new Map(totalByProject),
            total,
            overdueTotal: total,
            rows,
          };
        }
        const [totals, overdueTotals, rows] = await Promise.all([
          db.task.groupBy({
            by: ["projectId"],
            where,
            _count: { _all: true },
          }),
          db.task.groupBy({
            by: ["projectId"],
            where: { ...where, ...overdueClause },
            _count: { _all: true },
          }),
          findRows(),
        ]);
        return {
          totalByProject: new Map(totals.map((row) => [row.projectId, row._count._all])),
          overdueByProject: new Map(overdueTotals.map((row) => [row.projectId, row._count._all])),
          total: totals.reduce((sum, row) => sum + row._count._all, 0),
          overdueTotal: overdueTotals.reduce((sum, row) => sum + row._count._all, 0),
          rows,
        };
      })();
  const { totalByProject, overdueByProject, total, overdueTotal, rows } = aggregates;
  if (total === 0) return empty;

  const boards: MyTasksSummaryBoard[] = scopedProjects
    .filter((project) => totalByProject.has(project.id))
    .map((project) => ({
      project_id: project.id,
      board: project.title ?? project.name,
      total: totalByProject.get(project.id) ?? 0,
      overdue: overdueByProject.get(project.id) ?? 0,
      ...(includeTasks
        ? {
            tasks: rows
              .filter((row) => row.projectId === project.id)
              .map((row) => ({
                task_id: row.id,
                ticket_number: row.ticketNumber,
                title: row.title,
                section: row.section,
                due_date: row.dueDate ? row.dueDate.toISOString() : null,
                priority: row.priority?.Priority_Value ?? null,
                overdue:
                  row.dueDate != null &&
                  row.dueDate < now &&
                  !(doneByProject.get(row.projectId) ?? []).includes(
                    row.section ?? ""
                  ),
                url: buildMcpTaskUrl(row.projectId, row.uniqueIndex),
              })),
          }
        : {}),
    }))
    .sort((a, b) => b.overdue - a.overdue || b.total - a.total);

  return {
    success: true,
    total,
    overdue_total: overdueTotal,
    board_count: boards.length,
    returned: rows.length,
    truncated: rows.length < total,
    boards,
  };
}
