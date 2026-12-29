import type { ProjectId, SectionId, TaskId } from "@/lib/ids";

export type ConnectOverlayState = { eligible: boolean; sectionId?: SectionId };

export type FirstTaskPointerPayload = {
  eligible: boolean;
  starterTaskId?: TaskId;
  sectionId?: SectionId;
  connectOverlay?: ConnectOverlayState;
};

export const FIRST_TASK_POINTER_QUERY_KEY = "first-task-pointer";

export const FIRST_TASK_POINTER_STALE_TIME = 30_000;

export const firstTaskPointerQueryKey = (projectId: ProjectId) => [FIRST_TASK_POINTER_QUERY_KEY, projectId];

export async function fetchFirstTaskPointer(projectId: ProjectId, signal?: AbortSignal): Promise<FirstTaskPointerPayload> {
  const response = await fetch(`/api/projects/first-task-pointer?projectId=${projectId}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("First-task pointer unavailable");
  return response.json();
}
