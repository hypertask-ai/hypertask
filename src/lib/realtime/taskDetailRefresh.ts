import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import type { QueryClient } from "@tanstack/react-query";
import { COMMENT_EVENT, TASK_EVENT } from "./shared";

type TaskDetailRealtimeRefreshInput = {
  event: string;
  currentUserId?: UserId | number | string | null;
  originUserId?: UserId | number | string | null;
};

type RealtimeTaskIdentity = {
  id?: number | null;
  projectId?: ProjectId | number | null;
  uniqueIndex?: number | string | null;
};

type RealtimeTaskStaleness = RealtimeTaskIdentity & {
  description?: string;
  description_?: unknown;
  descriptionJson?: unknown;
  sectionChangedAt?: string;
  lastCommentAt?: string | null;
};

export function shouldRefetchTaskDetail({
  event,
}: TaskDetailRealtimeRefreshInput): boolean {
  return event === COMMENT_EVENT || event === TASK_EVENT;
}

export function shouldSyncTaskDetailContent(
  event: string,
  preserveEditorContent: boolean
): boolean {
  return event === TASK_EVENT && !preserveEditorContent;
}

export function shouldPreserveTaskEditorContent({
  hasDraft,
  hasDraftInit,
  editMode,
  uploadingDescription,
}: {
  hasDraft: boolean;
  hasDraftInit: boolean;
  editMode?: string | null;
  uploadingDescription?: unknown;
}): boolean {
  return (
    hasDraft ||
    hasDraftInit ||
    editMode === "description" ||
    editMode === "description-ai" ||
    Boolean(uploadingDescription)
  );
}

export function mergeRealtimeTaskDetail<T extends RealtimeTaskStaleness>(
  currentTask: T | null,
  fetchedTask: T,
  includeTaskContent: boolean
): T {
  const isSameTask =
    currentTask?.id != null &&
    currentTask.id === fetchedTask.id &&
    currentTask.projectId === fetchedTask.projectId &&
    String(currentTask.uniqueIndex) === String(fetchedTask.uniqueIndex);

  if (!isSameTask || includeTaskContent) return fetchedTask;

  return {
    ...fetchedTask,
    description: currentTask.description,
    description_: currentTask.description_,
    descriptionJson: currentTask.descriptionJson,
  };
}

const pendingTaskAssigneeWrites = new Map<TaskId | number, number>();

export function beginTaskAssigneeWrite(taskId: TaskId | number): () => void {
  pendingTaskAssigneeWrites.set(taskId, (pendingTaskAssigneeWrites.get(taskId) ?? 0) + 1);
  return () => {
    const remaining = (pendingTaskAssigneeWrites.get(taskId) ?? 0) - 1;
    if (remaining > 0) pendingTaskAssigneeWrites.set(taskId, remaining);
    else pendingTaskAssigneeWrites.delete(taskId);
  };
}

export function preserveTaskAssigneesChangedDuringFetch<
  T extends RealtimeTaskIdentity & { assignees?: unknown },
>(
  currentTask: T | null,
  fetchedTask: T,
  assigneesAtFetchStart: T["assignees"],
): T {
  return currentTask &&
    currentTask.id === fetchedTask.id &&
    currentTask.projectId === fetchedTask.projectId &&
    (currentTask.assignees !== assigneesAtFetchStart ||
      (currentTask.id != null && pendingTaskAssigneeWrites.has(currentTask.id)))
    ? { ...fetchedTask, assignees: currentTask.assignees }
    : fetchedTask;
}

type TaskDetailSatelliteFields = {
  id?: number | null;
  priority?: unknown;
  estimate?: unknown;
};

type TaskDetailQueryClient = {
  cancelQueries: (opts: { queryKey: unknown[] }) => Promise<unknown>;
  setQueryData: (key: unknown[], data: unknown) => void;
  invalidateQueries: (opts: { queryKey: unknown[] }) => Promise<unknown>;
};

export async function seedTaskDetailSatelliteCaches<
  T extends TaskDetailSatelliteFields,
>(
  queryClient: Pick<
    TaskDetailQueryClient,
    "cancelQueries" | "setQueryData" | "invalidateQueries"
  >,
  task: T
): Promise<void> {
  const taskId = task.id;
  if (taskId == null) return;

  await Promise.all([
    queryClient.cancelQueries({ queryKey: ["priority", taskId] }),
    queryClient.cancelQueries({ queryKey: ["estimate", taskId] }),
    queryClient.cancelQueries({ queryKey: ["taskLabels", taskId] }),
  ]);

  if ("priority" in task) {
    queryClient.setQueryData(["priority", taskId], task.priority ?? null);
  }
  if ("estimate" in task) {
    queryClient.setQueryData(["estimate", taskId], task.estimate ?? null);
  }
  await queryClient.invalidateQueries({ queryKey: ["taskLabels", taskId] });
}

export async function refreshTaskDetailQueryCache<T extends TaskDetailSatelliteFields>({
  queryClient,
  taskId,
  fetchTask,
  readQueryKey,
  refreshSatellites = true,
}: {
  queryClient: TaskDetailQueryClient;
  taskId: TaskId | number;
  fetchTask: (signal?: AbortSignal) => Promise<T | null>;
  readQueryKey?: readonly unknown[];
  refreshSatellites?: boolean;
}): Promise<T | null> {
  await queryClient.cancelQueries({ queryKey: ["task-", taskId] });
  let task: T | null;
  if (readQueryKey) {
    const client = queryClient as QueryClient;
    const queryKey = readQueryKey;
    await client.cancelQueries({ queryKey, exact: true });
    task = await client.fetchQuery({ queryKey, staleTime: 0, queryFn: ({ signal }) => fetchTask(signal) });
  } else task = await fetchTask();
  if (task) {
    queryClient.setQueryData(["task-", taskId], task);
    if (refreshSatellites) await seedTaskDetailSatelliteCaches(queryClient, task);
  }
  return task;
}

export function shouldApplyRealtimeTaskDetail({
  cancelled,
  expectedTaskId,
  expectedProjectId,
  expectedUniqueIndex,
  task,
}: {
  cancelled: boolean;
  expectedTaskId: TaskId | number;
  expectedProjectId: ProjectId | number;
  expectedUniqueIndex: number | string;
  task: RealtimeTaskIdentity;
}): boolean {
  return (
    !cancelled &&
    task.id === expectedTaskId &&
    task.projectId === expectedProjectId &&
    String(task.uniqueIndex) === String(expectedUniqueIndex)
  );
}
