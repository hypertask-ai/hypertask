import {
  HTPR_9921_DEDUPE_API_STORMS_FLAG,
  HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG,
} from "@/lib/flags/keys";
import { useFlag } from "@/hooks/useFlag";
import { getHyperRoute } from "@/lib/constants/APIRouteConstants";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/lib/httpClient";
import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";

export const useGetHyperAI = (
  initialData?: any,
  options?: { enabled?: boolean },
) => {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  const batchRealtimeZeroDups = useFlag(HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG);
  return useQuery({
    queryKey: ["hyper-ai"],
    queryFn: () => getHyperObject(),
    enabled: options?.enabled ?? true,
    ...(batchRealtimeZeroDups
      ? { ...(initialData ? { initialData } : {}), staleTime: Infinity, retry: false }
      : {
          initialData: initialData ?? [],
          ...(dedupe ? { initialData, staleTime: 60 * 60 * 1000 } : {}),
        }),
  });
};

export const getHyperObject = async () => {
  try {
    const bootstrapped =
      await consumeEarlyAppShellBootstrapSlice<Record<string, unknown>>("hyperAi");
    if (bootstrapped && !Array.isArray(bootstrapped)) return bootstrapped;
    const hyper = await getJson(getHyperRoute);
    return hyper;
  } catch (error) {
    console.log("🤔 ~ getHyperObject ~ error:", error);
    throw error;
  }
};
