import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { useFlag } from "@/hooks/useFlag";
import { getHyperRoute } from "@/lib/constants/APIRouteConstants";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";

export const useGetHyperAI = (
  initialData?: any,
  options?: { enabled?: boolean },
) => {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  return useQuery({
    queryKey: ["hyper-ai"],
    queryFn: () => getHyperObject(),
    enabled: options?.enabled ?? true,
    initialData: dedupe ? initialData : initialData ?? [],
    staleTime: dedupe ? 60 * 60 * 1000 : 0,
  });
};

export const getHyperObject = async () => {
  try {
    const bootstrapped =
      await consumeEarlyAppShellBootstrapSlice<Record<string, unknown>>("hyperAi");
    if (bootstrapped && !Array.isArray(bootstrapped)) return bootstrapped;
    const hyper = await axios.get(getHyperRoute);
    return hyper.data;
  } catch (error) {
    console.log("🤔 ~ getHyperObject ~ error:", error);
    throw error;
  }
};
