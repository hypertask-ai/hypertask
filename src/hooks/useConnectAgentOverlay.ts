"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FIRST_TASK_POINTER_STALE_TIME,
  fetchFirstTaskPointer,
  firstTaskPointerQueryKey,
  type FirstTaskPointerPayload,
} from "@/lib/firstTaskPointerQuery";
import type { ProjectId } from "@/lib/ids";

type OverlayState = { eligible: boolean; sectionId?: number };

export function useConnectAgentOverlay(projectId: number, userId: number, active = true) {
  const enabled = active;
  const queryClient = useQueryClient();
  const queryKey = firstTaskPointerQueryKey(projectId as ProjectId);
  const { data, isPending, isError, isFetching } = useQuery<FirstTaskPointerPayload, Error, OverlayState>({
    queryKey,
    queryFn: async ({ signal }) => {
      return fetchFirstTaskPointer(projectId as ProjectId, signal);
    },
    select: (payload) => payload.connectOverlay ?? { eligible: false },
    enabled: enabled && projectId > 0 && userId > 0,
    staleTime: FIRST_TASK_POINTER_STALE_TIME,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const close = async () => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    {
      queryClient.setQueryData<FirstTaskPointerPayload>(queryKey, (previous) => ({ eligible: false, ...previous, connectOverlay: { eligible: false } }));
      return;
    }
  };
  return {
    enabled,
    blocked: enabled && !isError && (isPending || isFetching || data?.eligible === true),
    open: enabled && !isPending && !isFetching && !isError && data?.eligible === true,
    sectionId: data?.sectionId,
    close,
  };
}
