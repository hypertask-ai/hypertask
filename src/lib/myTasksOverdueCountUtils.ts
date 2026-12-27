import {
  DEFAULT_MY_TASKS_SCOPES,
  effectiveMyTasksScopes,
  type MyTasksScope,
} from "@/lib/myTasksScopes";
import type { UserId, AgentId, TaskId } from "@/lib/ids";

export type MyTasksViewOverdueCounts = {
  all: number;
  byViewId: Record<number, number>;
};

export const EMPTY_MY_TASKS_VIEW_OVERDUE_COUNTS: MyTasksViewOverdueCounts = {
  all: 0,
  byViewId: {},
};

export type MyTasksScopeMembership = {
  userId: UserId | number;
  watchingIds: Set<TaskId | number>;
  mentionedIds: Set<TaskId | number>;
};

const creatorId = (task: { userId?: unknown }): UserId | number | null => {
  const value = task.userId;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
};

export function taskMatchesMyTasksScopes(
  task: {
    id: TaskId | number;
    userId?: unknown;
    assignees?: Array<{ userId?: UserId | number | null; agentId?: AgentId | string | null }>;
  },
  scopes: MyTasksScope[] | undefined,
  membership: MyTasksScopeMembership,
): boolean {
  for (const scope of effectiveMyTasksScopes(
    scopes ?? DEFAULT_MY_TASKS_SCOPES,
  )) {
    if (scope === "assigned") {
      const assigned = (task.assignees ?? []).some(
        (row) =>
          row.userId === membership.userId &&
          (row.agentId === null || row.agentId === undefined),
      );
      if (assigned) return true;
    }
    if (scope === "created" && creatorId(task) === membership.userId) {
      return true;
    }
    if (scope === "watching" && membership.watchingIds.has(task.id)) {
      return true;
    }
    if (scope === "mentioned" && membership.mentionedIds.has(task.id)) {
      return true;
    }
  }
  return false;
}

export function mergeActiveViewOverdueCounts(
  remote: MyTasksViewOverdueCounts,
  activeViewId: number | null,
  activeCount: number,
): MyTasksViewOverdueCounts {
  if (activeViewId === null) {
    return { all: activeCount, byViewId: remote.byViewId };
  }
  return {
    all: remote.all,
    byViewId: { ...remote.byViewId, [activeViewId]: activeCount },
  };
}

export function parseMyTasksViewOverdueCounts(
  body: unknown,
): MyTasksViewOverdueCounts | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (typeof record.all !== "number" || !Number.isFinite(record.all)) {
    return null;
  }
  if (!record.byViewId || typeof record.byViewId !== "object") return null;
  const byViewId: Record<number, number> = {};
  for (const [key, value] of Object.entries(
    record.byViewId as Record<string, unknown>,
  )) {
    const id = Number(key);
    if (!Number.isFinite(id) || typeof value !== "number" || !Number.isFinite(value)) {
      continue;
    }
    byViewId[id] = value;
  }
  return { all: record.all, byViewId };
}

export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const next = new Date(now.getTime());
  next.setHours(24, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
}
