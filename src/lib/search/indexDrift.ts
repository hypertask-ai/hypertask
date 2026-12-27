import type { ProjectId, TaskId } from "@/lib/ids";
import {
  upsertAllCommentsToTurbopuffer,
  upsertTaskToTurbopuffer,
} from "@/utils/controllers/turbopuffer/turbopufferHelper";
export type DriftPass = { date: string; found: number };
export type DriftState = { afterId: number; found: number; results: DriftPass[]; countPostedOn?: string };
export type DriftTask = {
  id: number; title: string; status: string; ticketNumber: string | null;
  uniqueIndex: number | null; projectId: ProjectId | number; updatedAt: string; commentCount: number;
};
export type IndexedTaskTime = { updatedAt: string; keywordOnly?: boolean };
export type CommentCopyLabels = {
  taskTitle: string; taskStatus: string; taskTicketNumber: string;
  taskUniqueIndex: string; taskProjectId: string;
};
export type IndexedCommentCopy = CommentCopyLabels & { taskUpdatedAt: string; keywordOnly?: boolean };
export const COMMENT_COPY_LABELS = ["taskTitle", "taskStatus", "taskTicketNumber", "taskUniqueIndex", "taskProjectId"] as const;
function label(value: unknown): string {
  return value == null ? "" : String(value);
}
export function commentCopyLabels(task: DriftTask): CommentCopyLabels {
  return {
    taskTitle: label(task.title),
    taskStatus: label(task.status),
    taskTicketNumber: label(task.ticketNumber),
    taskUniqueIndex: label(task.uniqueIndex),
    taskProjectId: label(task.projectId),
  };
}
export function emptyDriftState(): DriftState {
  return { afterId: 0, found: 0, results: [] };
}
function laterEdit(editedAt: string, indexedAt: string | null): boolean {
  if (!indexedAt) return true;
  const edited = Date.parse(editedAt);
  const indexed = Date.parse(indexedAt);
  if (!Number.isFinite(edited) || !Number.isFinite(indexed)) return true;
  return edited > indexed;
}
export function taskRowDrifted(task: { updatedAt: string }, indexed: IndexedTaskTime | null): boolean {
  return !indexed || indexed.keywordOnly === true || laterEdit(task.updatedAt, indexed.updatedAt);
}
export function commentCopyDrifted(task: DriftTask, indexed: IndexedCommentCopy | null): boolean {
  if (task.commentCount === 0) return false;
  if (!indexed || indexed.keywordOnly === true) return true;
  const copied = commentCopyLabels(task);
  return COMMENT_COPY_LABELS.some((key) => copied[key] !== label(indexed[key]));
}
export function commentCopyDriftedByEditClock(task: DriftTask, indexed: IndexedCommentCopy | null): boolean {
  if (task.commentCount === 0) return false;
  if (!indexed || indexed.keywordOnly === true || label(indexed.taskTitle) !== label(task.title)) return true;
  return laterEdit(task.updatedAt, indexed.taskUpdatedAt);
}
export function commentsFollowTaskEdit(args: {
  titleChanged: boolean; status?: unknown; ticketNumber?: unknown; uniqueIndex?: unknown; projectId?: unknown;
}): boolean {
  return Boolean(args.titleChanged || args.status || args.ticketNumber || args.uniqueIndex || args.projectId);
}

export async function syncTaskEditSearchIndex(args: {
  taskId: TaskId | number; titleChanged: boolean; status?: unknown; ticketNumber?: unknown;
  uniqueIndex?: unknown; projectId?: unknown;
  upsertTask?: (taskId: TaskId | number) => Promise<unknown>;
  upsertComments?: (taskId: TaskId | number) => Promise<unknown>;
}): Promise<void> {
  await (args.upsertTask ?? upsertTaskToTurbopuffer)(args.taskId);
  if (commentsFollowTaskEdit(args)) await (args.upsertComments ?? upsertAllCommentsToTurbopuffer)(args.taskId);
}

export function recordDriftPass(results: DriftPass[], date: string, found: number): DriftPass[] {
  return [...results.filter((pass) => pass.date !== date), { date, found }].slice(-8);
}

export function driftPassRecorded(results: DriftPass[], date: string): boolean {
  return results.some((pass) => pass.date === date);
}

export type DriftFailure = { id: number; stage: "task" | "comments"; message: string };

export async function advanceIndexDrift(args: {
  tasks: DriftTask[]; indexedTasks: Map<number, IndexedTaskTime | null>;
  indexedComments: Map<number, IndexedCommentCopy | null>; batchFull: boolean; maxReindex: number;
  state: DriftState; reindexTask: (taskId: TaskId | number) => Promise<unknown>;
  reindexComments: (taskId: TaskId | number) => Promise<unknown>; maxFailures?: number;
  commentDrift?: (task: DriftTask, indexed: IndexedCommentCopy | null) => boolean;
}): Promise<{ state: DriftState; reindexed: number; passComplete: boolean; stopped: boolean; passFound: number | null; failed: DriftFailure[] }> {
  const state = { afterId: args.state.afterId, found: args.state.found, results: args.state.results, countPostedOn: args.state.countPostedOn };
  const maxFailures = args.maxFailures ?? 20;
  const commentDrift = args.commentDrift ?? commentCopyDrifted;
  const failed: DriftFailure[] = [];
  let reindexed = 0;
  if (args.tasks.length === 0) {
    return { state, reindexed, passComplete: true, stopped: false, passFound: state.found, failed };
  }
  for (const task of args.tasks) {
    const taskDrift = taskRowDrifted(task, args.indexedTasks.get(task.id) ?? null);
    const commentDrifted = commentDrift(task, args.indexedComments.get(task.id) ?? null);
    const drifted = taskDrift || commentDrifted;
    if (drifted && reindexed >= args.maxReindex) {
      return { state, reindexed, passComplete: false, stopped: true, passFound: null, failed };
    }
    if (taskDrift) {
      try {
        await args.reindexTask(task.id);
        reindexed += 1;
      } catch (error) {
        failed.push({ id: task.id, stage: "task", message: String((error as Error)?.message ?? error).slice(0, 200) });
      }
    }
    if (commentDrifted) {
      try {
        await args.reindexComments(task.id);
        reindexed += 1;
      } catch (error) {
        failed.push({ id: task.id, stage: "comments", message: String((error as Error)?.message ?? error).slice(0, 200) });
      }
    }
    if (drifted) state.found += 1;
    state.afterId = task.id;
    if (failed.length >= maxFailures) {
      return { state, reindexed, passComplete: false, stopped: true, passFound: null, failed };
    }
  }
  const passComplete = !args.batchFull;
  return { state, reindexed, passComplete, stopped: false, passFound: passComplete ? state.found : null, failed };
}
