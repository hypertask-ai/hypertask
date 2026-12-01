import { resolveTeamProviderEnabled } from "@/lib/aiProviders";

const TOKEN_PASS_MODELS = [
  { provider: "deepseek", model: "deepseek/deepseek-v4.1-flash" },
  { provider: "zhipu", model: "zai/glm-5.3-flash" },
] as const;

export function tokenPassModelsForSettings(settings: unknown): string[] {
  return TOKEN_PASS_MODELS
    .filter(({ provider }) => resolveTeamProviderEnabled(settings, provider))
    .map(({ model }) => model);
}
