import { getHyperRoute } from "@/lib/constants/APIRouteConstants";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/lib/httpClient";
import { consumeEarlyAppShellBootstrapSlice } from "@/lib/appShellBootstrap/client";

export const useGetHyperAI = (
  initialData?: any,
  options?: { enabled?: boolean },
) => {
  return useQuery({
    queryKey: ["hyper-ai"],
    queryFn: () => getHyperObject(),
    enabled: options?.enabled ?? true,
    ...(initialData ? { initialData } : {}), staleTime: Infinity, retry: false,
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
