import type { TaskId } from "@/lib/ids";

export function timeEntryCreatedInvalidationKeys(taskId: TaskId | number) {
  return [
    ["time", "report"],
    ["time", "task", taskId],
    ["time", "entries", taskId],
    ["time", "running"],
    ["time", "running-board"],
  ] as const;
}
