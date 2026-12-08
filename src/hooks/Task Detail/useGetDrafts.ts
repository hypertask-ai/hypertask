import { getDraftsHelper } from "@/utils/api/Task Detail";
import { useHydrated } from "@/hooks/General/useHydrated";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG } from "@/lib/flags/keys";
import { useQuery } from "@tanstack/react-query";



export const useGetDrafts = (
  taskId: number,
  userId: number | undefined,
  initialData?: any
) => {
  const batchRealtimeZeroDups = useFlag(HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG);
  const queryKey = ["draft for [task,userId]:", taskId, userId];
  return useQuery({
    queryKey,
    queryFn: () => getDraftsHelper(taskId, userId!),
    ...(batchRealtimeZeroDups
      ? { placeholderData: initialData ?? [], staleTime: 60_000 }
      : { initialData: initialData ?? [] }),
    enabled: !!userId && !!taskId,
    ...(useHydrated() ? {} : { queryKey: [...queryKey, "hydrating"], enabled: false }),
  });
};
