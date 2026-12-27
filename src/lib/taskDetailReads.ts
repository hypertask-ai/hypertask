import type { QueryClient } from "@tanstack/react-query";
import type { ITask } from "@/models/model";
import { cachedTaskDetailKey, TaskAccessDeniedError } from "@/lib/navigation/cachedTaskDetail";
import type { TaskDetailMeta } from "@/utils/api/global/apiHelpers/getTaskDetailMeta";
import { getJson } from "@/lib/httpClient";
import type { UserId, ProjectId, TaskId } from "@/lib/ids";

export const taskDetailReadKey = (userId: UserId | number, taskId: TaskId | number) =>
  [...cachedTaskDetailKey(userId, taskId), "read"] as const;
export const taskDetailMetaKey = (taskId: TaskId | number) =>
  ["task-detail-meta", taskId] as const;

export const TASK_DETAIL_READ_FRESH_MS = 30_000;
export const shouldRefetchDetailOnMount = (query: { state: { dataUpdatedAt: number; isInvalidated: boolean } }) =>
  query.state.isInvalidated || Date.now() - query.state.dataUpdatedAt >= TASK_DETAIL_READ_FRESH_MS;

export type TaskDetailServerSeed = {
  userId: UserId | number;
  taskId: TaskId | number;
  projectId: ProjectId | number;
  uniqueIndex: number;
  updatedAt: number;
};

export function adoptTaskDetailServerSeed(queryClient: QueryClient, userId: UserId | number | null, task: ITask, seed?: TaskDetailServerSeed) {
  if (!seed || userId !== seed.userId || !(task.id > 0) || task.id !== seed.taskId ||
    task.projectId !== seed.projectId || task.uniqueIndex !== seed.uniqueIndex || task.status === "Deleted" ||
    !Number.isFinite(seed.updatedAt) || seed.updatedAt <= 0 || seed.updatedAt > Date.now() ||
    Date.now() - seed.updatedAt >= TASK_DETAIL_READ_FRESH_MS) return;
  const queryKey = taskDetailReadKey(userId, task.id);
  const state = queryClient.getQueryState(queryKey);
  if (state?.isInvalidated || state?.error || state?.fetchStatus === "fetching" || (state?.dataUpdatedAt ?? 0) > seed.updatedAt) return;
  queryClient.setQueryData(queryKey, task, { updatedAt: seed.updatedAt });
}

export function refreshTaskDetailReadAfterWrite(queryClient: QueryClient, userId: UserId | number, taskId: TaskId | number, updates: Partial<ITask> = {}) {
  const queryKey = taskDetailReadKey(userId, taskId);
  void queryClient.cancelQueries({ queryKey, exact: true });
  void queryClient.cancelQueries({ queryKey: taskDetailMetaKey(taskId), exact: true });
  queryClient.setQueryData<ITask>(queryKey, previous => previous ? { ...previous, ...updates } : undefined);
  void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
}

export async function fetchScopedTaskDetail(taskId: TaskId | number, projectId: ProjectId | number, uniqueIndex: number, signal: AbortSignal | undefined, options: Pick<RequestInit, "cache" | "credentials"> & { cacheBust?: boolean }) {
  const { cacheBust, ...requestOptions } = options;
  const response = await fetch(
    `/api/tasks/getTask?project=project-${projectId}&uniqueIndex=${uniqueIndex}${cacheBust ? `&_=${Date.now()}` : ""}`,
    { signal, ...requestOptions },
  );
  if ([401, 403, 404].includes(response.status)) throw new TaskAccessDeniedError();
  if (!response.ok) throw new Error("Unable to load task");
  const task = await response.json() as ITask | null;
  if (!task || task.id !== taskId || task.status === "Deleted" || task.projectId !== projectId || task.uniqueIndex !== uniqueIndex) {
    throw new TaskAccessDeniedError();
  }
  return task;
}

const metaFields = { priority: "priority", estimate: "estimate", labels: "taskLabels", followers: "followersFor:" } as const;

export async function fetchTaskDetailMeta(queryClient: QueryClient, taskId: TaskId | number, refresh = false, freshForMs = 0) {
  const queryKey = taskDetailMetaKey(taskId);
  if (refresh) await queryClient.cancelQueries({ queryKey, exact: true });
  return queryClient.fetchQuery({
    queryKey,
    staleTime: freshForMs,
    queryFn: async ({ signal }) => {
      const fields = Object.entries(metaFields).map(([field, prefix]) => {
        const key = [prefix, taskId];
        return { field: field as keyof TaskDetailMeta, key, state: queryClient.getQueryState(key) };
      });
      const unsubscribe = queryClient.getQueryCache().subscribe(event => {
        if (event.type === "updated" && event.action.type === "success" &&
          fields.some(({ key }) => event.query.queryKey.length === 2 && event.query.queryKey[0] === key[0] && event.query.queryKey[1] === taskId)) {
          void queryClient.cancelQueries({ queryKey, exact: true });
        }
      });
      signal.addEventListener("abort", unsubscribe, { once: true });
      let data: TaskDetailMeta;
      try {
        data = await getJson<TaskDetailMeta>(`/api/tasks/detailMeta?taskId=${taskId}`, { signal });
      } finally {
        unsubscribe();
        signal.removeEventListener("abort", unsubscribe);
      }
      signal.throwIfAborted();
      for (const { field, key, state } of fields) {
        const current = queryClient.getQueryState(key);
        if ((current?.dataUpdateCount ?? 0) === (state?.dataUpdateCount ?? 0) &&
          (current?.dataUpdatedAt ?? 0) === (state?.dataUpdatedAt ?? 0)) {
          queryClient.setQueryData(key, data[field]);
        }
      }
      return data;
    },
  });
}
