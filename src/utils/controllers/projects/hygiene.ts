import prisma from "@/lib/prisma";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import { boardHygieneReport } from "@/lib/boardHygiene";
import { columnRoleFor } from "@/lib/mcp/boards/columnRole";
import { getProjectWhere } from "./getAllIncludes";

export async function getBoardHygiene(projectId: number, userId: number, agentId?: string | null, teamScope?: AgentTokenTeamScope | null) {
  const project = await prisma.project.findFirst({
    relationLoadStrategy: "join",
    where: { id: projectId, status: "Normal", ...getProjectWhere(userId, agentId, teamScope) },
    select: {
      id: true,
      section: { where: { deleted: false }, orderBy: { ranking: "asc" }, select: { id: true, section_title: true, isDone: true, wipLimit: true } },
      labels: { select: { id: true, value: true, createdAt: true, _count: { select: { task: { where: { task: { status: "Normal" } } } } } } },
      project_view: { select: { allViews: { where: { visibility: "Public" }, select: { board_filters: true } } } },
    },
  });
  if (!project) return null;
  const openSectionIds = project.section.filter(section => columnRoleFor(section) !== "done").map(section => section.id);
  const staleBefore = new Date(Date.now() - 7 * 86_400_000);
  let untaggedOpenTickets: number;
  let openBySection: Map<number | null, number>;
  let staleBySection: Map<number | null, number>;
  if (typeof prisma.$queryRaw === "function") {
    const rows = await prisma.$queryRaw<{ sectionId: number | null; openTickets: number; staleTickets: number; untaggedOpenTickets: number }[]>`
      SELECT
        t."sectionId",
        COUNT(*)::int AS "openTickets",
        COUNT(*) FILTER (WHERE t."updatedAt" < ${staleBefore})::int AS "staleTickets",
        COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM "TaskLabel" tl WHERE tl."taskId" = t."id"))::int AS "untaggedOpenTickets"
      FROM "Task" t
      WHERE t."projectId" = ${projectId}
        AND t."status"::text = 'Normal'
        AND (t."sectionId" IS NULL OR t."sectionId" = ANY(${openSectionIds}::int[]))
      GROUP BY t."sectionId"
    `;
    untaggedOpenTickets = rows.reduce((sum, row) => sum + row.untaggedOpenTickets, 0);
    openBySection = new Map(rows.map(row => [row.sectionId, row.openTickets]));
    staleBySection = new Map(rows.map(row => [row.sectionId, row.staleTickets]));
  } else {
    const [countedUntagged, openCounts, staleCounts] = await Promise.all([
      prisma.task.count({
        where: { projectId, status: "Normal", OR: [{ sectionId: { in: openSectionIds } }, { sectionId: null }], taskLabels: { none: {} } },
      }),
      prisma.task.groupBy({
        by: ["sectionId"],
        where: { projectId, status: "Normal", sectionId: { in: openSectionIds } },
        _count: { _all: true },
      }),
      prisma.task.groupBy({
        by: ["sectionId"],
        where: { projectId, status: "Normal", sectionId: { in: openSectionIds }, updatedAt: { lt: staleBefore } },
        _count: { _all: true },
      }),
    ]);
    untaggedOpenTickets = countedUntagged;
    openBySection = new Map(openCounts.map(count => [count.sectionId, count._count._all]));
    staleBySection = new Map(staleCounts.map(count => [count.sectionId, count._count._all]));
  }
  return boardHygieneReport({
    untaggedOpenTickets,
    columns: project.section.filter(section => openSectionIds.includes(section.id)).map(section => ({
      id: section.id, title: section.section_title,
      openTickets: openBySection.get(section.id) ?? 0,
      staleTickets: staleBySection.get(section.id) ?? 0,
      wipLimit: null,
    })),
    labels: project.labels.map(label => ({ ...label, taskCount: label._count.task })),
    publicViewFilters: project.project_view?.allViews.map(view => view.board_filters) ?? [],
  });
}
