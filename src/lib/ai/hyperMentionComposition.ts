import type { ProjectId, TaskId } from "@/lib/ids";

export function resolveHyperMentionComposition(input: {
  composedForTaskId?: number;
  composedForOwnerId?: number | string;
  composedForProjectId?: number;
  currentTaskId?: number;
  currentOwnerId?: number | string;
  currentProjectId?: number;
}): {
  taskId: TaskId | number | undefined;
  ownerId: number | string | undefined;
  projectId: ProjectId | number | undefined;
  taskIds: number[];
} {
  const useComposed = input.composedForTaskId != null;
  const taskId = useComposed ? input.composedForTaskId : input.currentTaskId;
  const ownerId = useComposed
    ? input.composedForOwnerId
    : input.currentOwnerId;
  const projectId = useComposed
    ? input.composedForProjectId
    : input.currentProjectId;
  return {
    taskId,
    ownerId,
    projectId,
    taskIds: [taskId].filter(
      (id): id is number => typeof id === "number" && Number.isFinite(id),
    ),
  };
}
