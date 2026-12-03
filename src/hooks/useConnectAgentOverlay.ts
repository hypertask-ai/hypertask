"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG } from "@/lib/flags/keys";
import {
  firstTaskPointerQueryKey,
  fetchFirstTaskPointer,
} from "@/lib/projects/firstTaskPointer";

type OverlayState = { eligible: boolean; sectionId?: number; connectEligible?: boolean };

export function useConnectAgentOverlay(projectId: number, userId: number, active = true) {
  const batchRealtimeZeroDups = useFlag(HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG);
  const enabled = active;
  const queryClient = useQueryClient();
  const queryKey = batchRealtimeZeroDups
    ? firstTaskPointerQueryKey(projectId)
    : ["connect-agent-overlay", userId, projectId];
  const { data, isPending, isError, isFetching } = useQuery<OverlayState>({
    queryKey,
    queryFn: batchRealtimeZeroDups
      ? ({ signal }) => fetchFirstTaskPointer(projectId, signal)
      : async ({ signal }) => {
          const response = await fetch(`/api/projects/first-task-pointer?projectId=${projectId}&connectOverlay=1`, { cache: "no-store", signal });
          if (!response.ok) throw new Error("Connect overlay unavailable");
          return response.json();
        },
    enabled: enabled && projectId > 0 && userId > 0,
    staleTime: batchRealtimeZeroDups ? 60_000 : 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const connectEligible = batchRealtimeZeroDups
    ? data?.connectEligible === true
    : data?.eligible === true;
  const close = async () => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<OverlayState>(queryKey, (current) => batchRealtimeZeroDups
      ? { ...current, eligible: current?.eligible ?? false, connectEligible: false }
      : { eligible: false });
  };
  return {
    enabled,
    blocked: enabled && !isError && (isPending || isFetching || connectEligible),
    open: enabled && !isPending && !isFetching && !isError && connectEligible,
    sectionId: data?.sectionId,
    close,
  };
}
