"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7549_FIRST_TASK_POINTER_FLAG } from "@/lib/flags/keys";

type OverlayState = { eligible: boolean; sectionId?: number };

export function useConnectAgentOverlay(projectId: number, userId: number, active = true) {
  const pointerEnabled = useFlag(HTPR_7549_FIRST_TASK_POINTER_FLAG);
  const enabled = active && pointerEnabled;
  const queryClient = useQueryClient();
  const queryKey = ["connect-agent-overlay", userId, projectId];
  const { data, isPending, isError, isFetching } = useQuery<OverlayState>({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/projects/first-task-pointer?projectId=${projectId}&connectOverlay=1`, { cache: "no-store", signal });
      if (!response.ok) throw new Error("Connect overlay unavailable");
      return response.json();
    },
    enabled: enabled && projectId > 0 && userId > 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const close = async () => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<OverlayState>(queryKey, { eligible: false });
  };
  return {
    enabled,
    blocked: enabled && !isError && (isPending || isFetching || data?.eligible === true),
    open: enabled && !isPending && !isFetching && !isError && data?.eligible === true,
    sectionId: data?.sectionId,
    close,
  };
}
