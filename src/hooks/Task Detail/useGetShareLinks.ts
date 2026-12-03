import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/keys";
import { useFlag } from "@/hooks/useFlag";
import { getTaskShareLink } from "@/utils/api/Task Detail";
import { useQuery } from "@tanstack/react-query";

const MINUTE = 1000 * 60;
export const taskShareLinkQuery = (taskId: number, projectId: number, userId: number) => ({
  queryKey: ["task-share-links", taskId, userId, projectId],
  queryFn: () => getTaskShareLink(taskId, projectId, userId),
  gcTime: 60 * MINUTE,
});

export const useGetTaskShareLinks = (
  taskId: number,
  projectId: number,
  userId: number,
  initialData?: any,
  enabled = true
) => {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  return useQuery({
    ...taskShareLinkQuery(taskId, projectId, userId),
    refetchOnMount: true,
    ...(dedupe ? { staleTime: 5 * MINUTE } : {}),
    enabled,
  });
};
