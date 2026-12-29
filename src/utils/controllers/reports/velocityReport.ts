import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11134_WITH_PROJECT_ACCESS_FLAG } from "@/lib/flags/definitions/htpr-11134-with-project-access";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import {
  buildVelocityReport,
  resolveVelocityRange,
  type VelocityCommentRow,
  type VelocityReport,
  type VelocityTaskRow,
  velocityWindow,
} from "@/lib/velocity";
import { doneColumnTitles, isDoneByName } from "@/lib/doneColumns";
import { getProjectWhere, withProjectAccess } from "@/utils/controllers/projects/getAllIncludes";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";

type LoadVelocityReportArgs = {
  projectId: number;
  userId: number;
  actingUserId: number;
  actingAgentId: string | null;
  teamScope: AgentTokenTeamScope | null;
  rangeKey: string | null;
  now?: Date;
};

export async function loadVelocityReport({
  projectId,
  userId,
  actingUserId,
  actingAgentId,
  teamScope,
  rangeKey,
  now = new Date(),
}: LoadVelocityReportArgs): Promise<VelocityReport | null> {
  const where = (await isFeatureEnabled(HTPR_11134_WITH_PROJECT_ACCESS_FLAG, userId))
    ? withProjectAccess(getProjectWhere(userId, null, teamScope), { id: projectId, AND: [getProjectWhere(actingUserId, actingAgentId, teamScope)] })
    : { id: projectId, ...getProjectWhere(userId, null, teamScope), AND: [getProjectWhere(actingUserId, actingAgentId, teamScope)] };
  const project = await prisma.project.findFirst({
    relationLoadStrategy: "join",
    where,
    select: {
      staleWarnDays: true,
      staleHotDays: true,
      section: {
        where: { deleted: false },
        select: { section_title: true, isDone: true },
      },
      owner: {
        select: { id: true, displayName: true, email: true },
      },
      members: {
        where: { agentId: null },
        select: {
          user: {
            select: { id: true, displayName: true, email: true },
          },
        },
      },
    },
  });

  if (!project) return null;

  const range = resolveVelocityRange(rangeKey);
  const { priorStart, windowStart } = velocityWindow(now, range);

  const [tasks, comments] = await Promise.all([
    prisma.task.findMany({
      relationLoadStrategy: "join",
      where: {
        projectId,
        project: getProjectWhere(actingUserId, actingAgentId, teamScope),
        deletedAt: null,
        status: { not: "Deleted" },
        OR: [
          { status: "Normal" },
          { updatedAt: { gte: priorStart } },
          { sectionChangedAt: { gte: priorStart } },
        ],
      },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        sectionChangedAt: true,
        lastCommentAt: true,
        section: true,
        status: true,
        assignees: {
          select: { userId: true },
        },
      },
    }),
    loadVelocityCommentActivity(projectId, windowStart, now),
  ]);

  const taskRows: VelocityTaskRow[] = tasks.map((task) => ({
    id: task.id,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    sectionChangedAt: task.sectionChangedAt,
    lastCommentAt: task.lastCommentAt,
    section: task.section,
    status: task.status,
    assigneeUserIds: task.assignees.map((assignee) => assignee.userId),
  }));
  const memberMap = new Map(
    [project.owner, ...project.members.map(({ user }) => user)].map((member) => [
      member.id,
      {
        userId: member.id as UserId,
        displayName: member.displayName ?? member.email,
        email: member.email,
      },
    ])
  );

  return buildVelocityReport(
    taskRows,
    comments,
    Array.from(memberMap.values()),
    now,
    range,
    {
      warnDays: project.staleWarnDays,
      hotDays: project.staleHotDays,
    },
    doneColumnTitles(project.section, isDoneByName)
  );
}

async function loadVelocityCommentActivity(
  projectId: number,
  windowStart: Date,
  now: Date
): Promise<VelocityCommentRow[]> {
  if (typeof prisma.$queryRaw === "function") {
    const rows = await prisma.$queryRaw<
      Array<{ creatorId: number; count: number; lastCommentAt: Date }>
    >`
      SELECT
        c."creatorId" AS "creatorId",
        COUNT(*)::int AS "count",
        MAX(c."createdAt") AS "lastCommentAt"
      FROM "Comment" AS c
      INNER JOIN "Task" AS t ON t.id = c."taskId"
      WHERE t."projectId" = ${projectId}
        AND t.status <> 'Deleted'::"Status"
        AND c."creatorId" IS NOT NULL
        AND c."createdAt" >= ${windowStart}
        AND c."createdAt" <= ${now}
      GROUP BY c."creatorId"
    `;
    return rows.map((row) => ({
      userId: Number(row.creatorId) as UserId,
      comments: Number(row.count),
      lastCommentAt:
        row.lastCommentAt instanceof Date
          ? row.lastCommentAt
          : new Date(row.lastCommentAt),
    }));
  }
  const comments = await prisma.comment.groupBy({
    by: ["creatorId"],
    where: {
      createdAt: { gte: windowStart, lte: now },
      task: { projectId },
    },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  return comments.flatMap((comment) =>
    comment.creatorId === null || comment._max.createdAt === null
      ? []
      : [
          {
            userId: comment.creatorId as UserId,
            comments: comment._count._all,
            lastCommentAt: comment._max.createdAt,
          },
        ]
  );
}
