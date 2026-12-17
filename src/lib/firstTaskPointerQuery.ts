export type ConnectOverlayState = { eligible: boolean; sectionId?: number };

export type FirstTaskPointerPayload = {
  eligible: boolean;
  starterTaskId?: number;
  sectionId?: number;
  connectOverlay?: ConnectOverlayState;
};

export const FIRST_TASK_POINTER_QUERY_KEY = "first-task-pointer";

export const FIRST_TASK_POINTER_STALE_TIME = 30_000;

export const firstTaskPointerQueryKey = (projectId: number) => [FIRST_TASK_POINTER_QUERY_KEY, projectId];

export async function fetchFirstTaskPointer(projectId: number, signal?: AbortSignal): Promise<FirstTaskPointerPayload> {
  const response = await fetch(`/api/projects/first-task-pointer?projectId=${projectId}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("First-task pointer unavailable");
  return response.json();
}
