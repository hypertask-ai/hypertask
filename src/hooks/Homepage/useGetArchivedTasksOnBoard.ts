import { ITask } from "@/models/model";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/lib/httpClient";

export const archivedTasksOnBoardQueryKey = (projectId?: number) =>
  ["archivedTasks", projectId] as const;

const getArchivedTasksOnBoard = (projectId: number) =>
  getJson(`/api/tasks/getArchivedTasksByProject?projectId=${projectId}`);

export const useGetArchivedTasksOnBoard = (
  projectId: number | undefined,
  enabled: boolean
) => {
  return useQuery<ITask[]>({
    queryKey: archivedTasksOnBoardQueryKey(projectId),
    queryFn: () => getArchivedTasksOnBoard(projectId!),
    enabled: enabled && !!projectId,
    refetchOnWindowFocus: false,
  });
};
