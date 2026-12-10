import {
  aiModelDefinitions,
  aiModelOptions,
  type TAiModelKey,
} from "@/lib/aiModelOptions";
import {
  AI_GATEWAY_BYOK_PROVIDER,
  AI_PROVIDERS,
  BASETEN_BYOK_PROVIDER,
  BASETEN_MODEL_SLUGS,
  type TAiProviderInfo,
  type TByokProviderKey,
} from "@/lib/aiProviders";

export const SAVE_DEBOUNCE_MS = 600;

export type ServerRow = {
  enabled: boolean;
  alwaysUse?: boolean;
  hasSecret: boolean;
  maskedKey: string | null;
  baseUrl?: string | null;
  gdprCompliant?: boolean;
  modelId?: string | null;
};

export type ByokKeyRow = ServerRow & { provider: TByokProviderKey };

export type TestResponse = {
  result: "works" | "invalid" | "no_credit" | "error";
  status: number | null;
  model: string;
  elapsedMs: number;
};

export type TestState = TestResponse | { result: "idle" } | { result: "testing" };

export type ProviderRow = {
  source: TByokProviderKey;
  label: string;
  placeholder: string;
  keyUrl: string;
  keyUrlLabel: string;
  badge?: string;
  chinaHosted?: boolean;
  gdprNote?: string;
  requestDestination?: string;
  modelLabels: string[];
};

export type CustomInputs = {
  apiKey: string;
  baseUrl: string;
  gdprCompliant: boolean;
  modelId: string;
};

function modelLabel(modelKey: TAiModelKey) {
  const option = aiModelOptions.find(
    (candidate) => candidate.modelKey === modelKey,
  );
  return (
    option?.title.replace(/ (Instant|Thinking|Light|High)$/, "") ?? modelKey
  );
}

function providerModelLabels(provider: TAiProviderInfo) {
  const labels = aiModelDefinitions
    .filter((model) => model.provider === provider.key)
    .map((model) => modelLabel(model.key));
  return [...new Set(labels)];
}

export const gatewayRow: ProviderRow = {
  source: AI_GATEWAY_BYOK_PROVIDER.byokKey,
  label: AI_GATEWAY_BYOK_PROVIDER.label,
  placeholder: AI_GATEWAY_BYOK_PROVIDER.keyPlaceholder,
  keyUrl: AI_GATEWAY_BYOK_PROVIDER.keyUrl,
  keyUrlLabel: AI_GATEWAY_BYOK_PROVIDER.keyUrlLabel,
  modelLabels: ["Entire AI catalog"],
};

export const basetenRow: ProviderRow = {
  source: BASETEN_BYOK_PROVIDER.byokKey,
  label: BASETEN_BYOK_PROVIDER.label,
  placeholder: BASETEN_BYOK_PROVIDER.keyPlaceholder,
  keyUrl: BASETEN_BYOK_PROVIDER.keyUrl,
  keyUrlLabel: BASETEN_BYOK_PROVIDER.keyUrlLabel,
  badge: BASETEN_BYOK_PROVIDER.badge,
  requestDestination: "Baseten",
  modelLabels: Object.keys(BASETEN_MODEL_SLUGS).map((key) => modelLabel(key as TAiModelKey)),
};

export const providerRows: ProviderRow[] = AI_PROVIDERS.map((provider) => ({
  source: provider.byokKey,
  label: provider.label,
  placeholder: provider.keyPlaceholder,
  keyUrl: provider.keyUrl,
  keyUrlLabel: provider.keyUrlLabel,
  badge: provider.badge,
  chinaHosted: provider.chinaHosted,
  gdprNote: provider.gdprNote,
  requestDestination: provider.requestDestination,
  modelLabels:
    provider.key === "openrouter"
      ? ["Legacy model routes"]
      : providerModelLabels(provider),
}));
