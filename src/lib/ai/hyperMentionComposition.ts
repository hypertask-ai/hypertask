import type { ProjectId, TaskId } from "@/lib/ids";

export function resolveHyperMentionComposition(input: {
  composedForTaskId?: number;
  composedForOwnerId?: number | string;
  composedForProjectId?: number;
  currentTaskId?: number;
  currentOwnerId?: number | string;
  currentProjectId?: number;
}): {
  taskId: TaskId | undefined;
  ownerId: number | string | undefined;
  projectId: ProjectId | undefined;
  taskIds: TaskId[];
} {
  const useComposed = input.composedForTaskId != null;
  const taskId = (useComposed ? input.composedForTaskId : input.currentTaskId) as TaskId | undefined;
  const ownerId = useComposed
    ? input.composedForOwnerId
    : input.currentOwnerId;
  const projectId = (useComposed
    ? input.composedForProjectId
    : input.currentProjectId) as ProjectId | undefined;
  return {
    taskId,
    ownerId,
    projectId,
    taskIds: [taskId].filter(
      (id): id is TaskId => typeof id === "number" && Number.isFinite(id),
    ),
  };
}
