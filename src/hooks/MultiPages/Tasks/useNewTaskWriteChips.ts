import { useMemo } from "react";
import { getJson } from "@/lib/httpClient";
import { useQuery } from "@tanstack/react-query";
import {
  buildNewTaskWriteChips,
  type NewTaskWriteChip,
} from "@/lib/ai/newTaskWrite";
import type { TaskTemplateSummary } from "@/lib/taskTemplatePrefill";

export function useNewTaskWriteChips(
  projectId: number | undefined,
  active: boolean,
): NewTaskWriteChip[] {
  const { data } = useQuery({
    queryKey: ["task-templates", projectId, "write-chips"],
    enabled: false,
    staleTime: 60_000,
    queryFn: async () =>
      (
        await getJson<{ templates: TaskTemplateSummary[] }>(
          projectId === undefined ? "/api/task-templates" : `/api/task-templates?projectId=${encodeURIComponent(projectId)}`,
        )
      ).templates,
  });
  return useMemo(() => buildNewTaskWriteChips(data), [data]);
}
