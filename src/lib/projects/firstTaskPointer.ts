export type FirstTaskPointerState = {
  eligible: boolean;
  starterTaskId?: number;
  sectionId?: number;
  connectEligible?: boolean;
};

export const firstTaskPointerQueryKey = (projectId: number) =>
  ["first-task-pointer", projectId] as const;

export async function fetchFirstTaskPointer(
  projectId: number,
  signal?: AbortSignal,
): Promise<FirstTaskPointerState> {
  const response = await fetch(
    `/api/projects/first-task-pointer?projectId=${projectId}&connectOverlay=1`,
    { signal, cache: "no-store" },
  );
  if (!response.ok) throw new Error("First-task pointer unavailable");
  return response.json();
}
