import { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
import { useFlag } from "@/hooks/useFlag";
import axios from "axios";
import type { AiDefaultModelContext } from "@/lib/aiModelOptions";
import { useQuery } from "@tanstack/react-query";
import {
  AI_PROVIDERS,
  enabledProvidersForTeam,
  type TAiProviderKey,
} from "@/lib/aiProviders";

export type TeamAiProviderRow = {
  key: TAiProviderKey;
  label: string;
  chinaHosted: boolean;
  gdprNote?: string;
  enabled: boolean;
};

export type TeamAiProvidersResponse = {
  canManage?: boolean;
  ownerName?: string | null;
  defaultModelContext?: Pick<AiDefaultModelContext, "openaiOnlyDefaultEnabled" | "hasDirectOpenAiKey" | "hasClaudeRoute">;
  gdprSafeMode: boolean;
  ownKeyOnly?: boolean;
  providers: TeamAiProviderRow[];
};

const defaultProviders: TeamAiProviderRow[] = AI_PROVIDERS.map((provider) => ({
  key: provider.key,
  label: provider.label,
  chinaHosted: provider.chinaHosted,
  gdprNote: provider.gdprNote,
  enabled: provider.defaultEnabled,
}));

export const teamOwnerOnlyNotice = (ownerName: string | null) =>
  ownerName
    ? `Only the team owner, ${ownerName}, can change this.`
    : "Only the team owner can change this.";

export const teamAiProvidersQueryKey = (teamId: string | null | undefined) => [
  "teamAiProviders",
  teamId ?? null,
];

export function useTeamAiProviders(teamId: string | null | undefined) {
  const dedupe = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);
  const query = useQuery<TeamAiProvidersResponse>({
    queryKey: teamAiProvidersQueryKey(teamId),
    enabled: Boolean(teamId),
    staleTime: dedupe ? 5 * 60 * 1000 : 0,
    refetchOnWindowFocus: !dedupe,
    queryFn: async () => {
      const { data } = await axios.get<TeamAiProvidersResponse>(
        "/api/teams/aiProviderSettings",
        { params: { teamId } },
      );
      return data;
    },
  });

  const providers = query.data?.providers ?? defaultProviders;

  return {
    canManage: query.data ? query.data.canManage === true : null,
    defaultModelContext: query.data?.defaultModelContext,
    enabledProviders: query.data
      ? providers
          .filter((provider) => provider.enabled)
          .map((provider) => provider.key)
      : enabledProvidersForTeam(undefined),
    isLoading: Boolean(teamId) && query.isLoading,
    gdprSafeMode: query.data?.gdprSafeMode ?? false,
    ownerName: query.data?.ownerName ?? null,
    ownKeyOnly: query.data?.ownKeyOnly === true,
    providers,
    refetch: query.refetch,
  };
}
