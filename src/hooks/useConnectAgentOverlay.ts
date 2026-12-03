"use client";

import { useFlag } from "@/hooks/useFlag";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG } from "@/lib/flags/keys";
import {
  FIRST_TASK_POINTER_STALE_TIME,
  fetchFirstTaskPointer,
  firstTaskPointerQueryKey,
  type FirstTaskPointerPayload,
} from "@/lib/firstTaskPointerQuery";

type OverlayState = { eligible: boolean; sectionId?: number };

export function useConnectAgentOverlay(projectId: number, userId: number, active = true) {
  const deferInboxAndFinalDups = useFlag(HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG);
  const enabled = active;
  const queryClient = useQueryClient();
  const legacyKey = ["connect-agent-overlay", userId, projectId];
  const queryKey = deferInboxAndFinalDups ? firstTaskPointerQueryKey(projectId) : legacyKey;
  const { data, isPending, isError, isFetching } = useQuery<FirstTaskPointerPayload, Error, OverlayState>({
    queryKey,
    queryFn: async ({ signal }) => {
      if (deferInboxAndFinalDups) return fetchFirstTaskPointer(projectId, signal);
      const response = await fetch(`/api/projects/first-task-pointer?projectId=${projectId}&connectOverlay=1`, { cache: "no-store", signal });
      if (!response.ok) throw new Error("Connect overlay unavailable");
      return response.json();
    },
    select: deferInboxAndFinalDups ? (payload) => payload.connectOverlay ?? { eligible: false } : undefined,
    enabled: enabled && projectId > 0 && userId > 0,
    staleTime: deferInboxAndFinalDups ? FIRST_TASK_POINTER_STALE_TIME : 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const close = async () => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    if (deferInboxAndFinalDups) {
      queryClient.setQueryData<FirstTaskPointerPayload>(queryKey, (previous) =>
        previous
          ? { ...previous, connectOverlay: { eligible: false } }
          : { eligible: false, connectOverlay: { eligible: false } },
      );
      return;
    }
    queryClient.setQueryData(queryKey, { eligible: false });
  };
  return {
    enabled,
    blocked: enabled && !isError && (isPending || isFetching || data?.eligible === true),
    open: enabled && !isPending && !isFetching && !isError && data?.eligible === true,
    sectionId: data?.sectionId,
    close,
  };
}
