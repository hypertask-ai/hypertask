import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { useFlag } from "@/hooks/useFlag";
import { getTaskShareLink } from "@/utils/api/Task Detail";
import { useQuery } from "@tanstack/react-query";

const MINUTE = 1000 * 60;
export const useGetTaskShareLinks = (
  taskId: number,
  projectId: number,
  userId: number,
  initialData?: any,
  enabled = true
) => {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  return useQuery({
    queryKey: ["task-share-links", taskId, userId, projectId],
    queryFn: () => getTaskShareLink(taskId, projectId, userId),
    gcTime: 60 * MINUTE,
    staleTime: dedupe ? 5 * MINUTE : 0,
    enabled,
  });
};
