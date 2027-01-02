import type { ProjectId, TaskId } from "@/lib/ids";
import { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import turbopuffer, { turbopufferNamespaces } from "@/lib/turbopuffer";
import {
  advanceIndexDrift,
  commentCopyDrifted,
  emptyDriftState,
  recordDriftPass,
  type DriftFailure,
  type DriftState,
  type DriftTask,
  type IndexedCommentCopy,
  type IndexedTaskTime,
} from "@/lib/search/indexDrift";
import {
  upsertAllCommentsToTurbopuffer,
  upsertTaskToTurbopuffer,
} from "@/utils/controllers/turbopuffer/turbopufferHelper";

export const DRIFT_SCAN_BATCH = 50;
const DRIFT_COMMENT_QUERY_CONCURRENCY = 8;
export const DRIFT_PAGE_CAP = 400;
export const DRIFT_MAX_REINDEX = 100;
export const DRIFT_MAX_FAILURES = 20;
export const DRIFT_TIME_BUDGET_MS = 250_000;
export const DRIFT_STATE_KEY = "search-index-drift:htpr-9016";
export const DRIFT_COUNT_TICKET = "HTPR-9016";
export const DRIFT_COUNT_BOARD_ID = 15;

export function driftCountText(found: number, date: string): string {
  return `Search index drift ${found} on ${date}`;
}

type Page = {
  tasks: DriftTask[];
  indexedTasks: Map<number, IndexedTaskTime | null>;
  indexedComments: Map<number, IndexedCommentCopy | null>;
  batchFull: boolean;
};

type CommentDrift = (task: DriftTask, indexed: IndexedCommentCopy | null) => boolean;

type DriftDeps = {
  loadPage: (afterId: number, take: number) => Promise<Page>;
  reindexTask: (taskId: TaskId) => Promise<unknown>;
  reindexComments: (taskId: TaskId) => Promise<unknown>;
  today: () => string;
  now?: () => number;
  commentDrift?: CommentDrift;
};

function textAttr(row: { [key: string]: unknown } | undefined, key: string) {
  const value = row?.[key];
  return value == null ? "" : String(value);
}

function keywordOnlyAttr(row: { [key: string]: unknown } | undefined) {
  return row?.keywordOnly === true;
}

type DriftQuery = Parameters<ReturnType<typeof turbopuffer.namespace>["query"]>[0];

async function queryRows(name: string, body: DriftQuery) {
  const response = await turbopuffer.namespace(name).query(body);
  return (response.rows ?? []) as { id?: unknown; [key: string]: unknown }[];
}

async function loadIndexedCommentCopy(task: DriftTask): Promise<IndexedCommentCopy | null> {
  const [row] = await queryRows(turbopufferNamespaces.comment.name, {
    filters: ["taskId", "Eq", String(task.id)],
    rank_by: ["taskUpdatedAt", "asc"],
    top_k: 1,
    include_attributes: ["taskTitle", "taskStatus", "taskTicketNumber", "taskUniqueIndex", "taskProjectId", "taskUpdatedAt", "keywordOnly"],
    consistency: { level: "strong" },
  });
  if (!row) return null;
  return {
    taskTitle: textAttr(row, "taskTitle"),
    taskStatus: textAttr(row, "taskStatus"),
    taskTicketNumber: textAttr(row, "taskTicketNumber"),
    taskUniqueIndex: textAttr(row, "taskUniqueIndex"),
    taskProjectId: textAttr(row, "taskProjectId"),
    taskUpdatedAt: textAttr(row, "taskUpdatedAt"),
    keywordOnly: keywordOnlyAttr(row),
  };
}

export async function loadIndexDriftPage(afterId: number, take: number): Promise<Page> {
  const rows = await prisma.task.findMany({
    where: { id: { gt: afterId } },
    orderBy: { id: "asc" },
    take,
    select: {
      id: true, title: true, status: true, ticketNumber: true,
      uniqueIndex: true, projectId: true, updatedAt: true,
    },
  });
  const ids = rows.map((row) => row.id);
  const taskIds = ids.map(String);
  const [groups, indexedRows] = ids.length
    ? await Promise.all([
        prisma.comment.groupBy({
          by: ["taskId"],
          where: { taskId: { in: ids }, activity: { equals: Prisma.DbNull } },
          _count: { _all: true },
        }),
        queryRows(turbopufferNamespaces.task.name, {
          filters: ["id", "In", taskIds],
          rank_by: ["id", "asc"],
          top_k: taskIds.length,
          include_attributes: ["updatedAt", "keywordOnly"],
          consistency: { level: "strong" },
        }),
      ])
    : [[], []];
  const counts = new Map(groups.map((group) => [group.taskId, group._count._all]));
  const tasks: DriftTask[] = rows.map((row) => ({
    id: row.id as TaskId,
    title: row.title ?? "",
    status: row.status ?? "",
    ticketNumber: row.ticketNumber,
    uniqueIndex: row.uniqueIndex,
    projectId: row.projectId as ProjectId,
    updatedAt: row.updatedAt?.toISOString() ?? "",
    commentCount: counts.get(row.id) ?? 0,
  }));
  const indexedTasks = new Map<number, IndexedTaskTime | null>();
  for (const id of ids) indexedTasks.set(id, null);
  for (const row of indexedRows) {
    const id = Number(row.id);
    if (!Number.isInteger(id)) continue;
    indexedTasks.set(id, { updatedAt: textAttr(row, "updatedAt"), keywordOnly: keywordOnlyAttr(row) });
  }
  const indexedComments = new Map<number, IndexedCommentCopy | null>();
  const commented = tasks.filter((task) => task.commentCount !== 0);
  for (let offset = 0; offset < commented.length; offset += DRIFT_COMMENT_QUERY_CONCURRENCY) {
    const chunk = commented.slice(offset, offset + DRIFT_COMMENT_QUERY_CONCURRENCY);
    const copies = await Promise.all(chunk.map(loadIndexedCommentCopy));
    chunk.forEach((task, index) => indexedComments.set(task.id, copies[index]));
  }
  return { tasks, indexedTasks, indexedComments, batchFull: rows.length === take };
}

export async function postSearchIndexDriftCount(found: number, date: string): Promise<boolean> {
  const task = await prisma.task.findFirst({
    where: { ticketNumber: DRIFT_COUNT_TICKET, projectId: DRIFT_COUNT_BOARD_ID },
    select: { id: true },
  });
  if (!task) return false;
  const text = driftCountText(found, date);
  const existing = await prisma.comment.findFirst({
    where: {
      taskId: task.id,
      agentDisplayName: "Hypertask",
      commentText: { startsWith: "Search index drift ", contains: ` on ${date}` },
    },
    select: { id: true },
  });
  if (existing) return true;
  await prisma.comment.create({
    data: { taskId: task.id, text: `<p>${text}</p>`, commentText: text, agentDisplayName: "Hypertask" },
    select: { id: true },
  });
  return true;
}

const DEFAULT_DEPS: DriftDeps = {
  loadPage: loadIndexDriftPage,
  reindexTask: (taskId) => upsertTaskToTurbopuffer(taskId, { strict: true }),
  reindexComments: (taskId) => upsertAllCommentsToTurbopuffer(taskId, { strict: true }),
  today: () => new Date().toISOString().slice(0, 10),
  now: () => Date.now(),
  commentDrift: commentCopyDrifted,
};

export async function runIndexDriftRepair(
  state: DriftState = emptyDriftState(),
  overrides: Partial<DriftDeps> = {},
) {
  const deps: DriftDeps = { ...DEFAULT_DEPS, ...overrides };
  const clock = deps.now ?? (() => Date.now());
  const deadline = clock() + DRIFT_TIME_BUDGET_MS;
  let current: DriftState = {
    afterId: state.afterId, found: state.found, results: state.results ?? [], countPostedOn: state.countPostedOn,
  };
  let scanned = 0;
  let reindexed = 0;
  const failed: DriftFailure[] = [];
  for (let batch = 0; batch < DRIFT_PAGE_CAP && clock() < deadline && reindexed < DRIFT_MAX_REINDEX; batch += 1) {
    const page = await deps.loadPage(current.afterId, DRIFT_SCAN_BATCH);
    scanned += page.tasks.length;
    const outcome = await advanceIndexDrift({
      tasks: page.tasks,
      indexedTasks: page.indexedTasks,
      indexedComments: page.indexedComments,
      batchFull: page.batchFull,
      maxReindex: DRIFT_MAX_REINDEX - reindexed,
      maxFailures: DRIFT_MAX_FAILURES - failed.length,
      state: current,
      reindexTask: deps.reindexTask,
      reindexComments: deps.reindexComments,
      commentDrift: deps.commentDrift,
    });
    current = outcome.state;
    reindexed += outcome.reindexed;
    failed.push(...outcome.failed);
    if (failed.length >= DRIFT_MAX_FAILURES) break;
    if (outcome.passComplete && outcome.passFound != null) {
      return {
        state: {
          afterId: 0,
          found: 0,
          results: recordDriftPass(current.results, deps.today(), outcome.passFound),
          countPostedOn: current.countPostedOn,
        },
        scanned,
        reindexed,
        passComplete: true,
        passFound: outcome.passFound,
        failed,
      };
    }
    if (outcome.stopped || page.tasks.length === 0) break;
  }
  return { state: current, scanned, reindexed, passComplete: false, passFound: null, failed };
}
