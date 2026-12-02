import { useTeamAiProviders } from "@/hooks/useTeamAiProviders";

export function useAiDefaultModelContext(teamId: string | null | undefined) {
  return useTeamAiProviders(teamId).defaultModelContext;
}
