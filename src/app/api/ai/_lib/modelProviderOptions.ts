import type { ImageModel, LanguageModel } from "ai";
import { INCLUDED_WITH_HYPERTASK_GATEWAY_TAG, isSystemAiFeature } from "@/lib/aiUsageClassification";
import type { TAiModelOption } from "@/lib/aiModelOptions";
import { PLATFORM_ANTHROPIC_USAGE_PROVIDER } from "@/app/api/ai/_lib/aiFunding";
import { platformAnthropicFundedModels } from "./modelProviderState";
import { configureAiModelUsage, modelUsageContexts } from "./modelProviderUsage";
import type {
  AiGatewayFeature,
  AiGatewayTags,
  AiProviderOptions,
  GatewayTaggedProviderOptions,
} from "./modelProviderTypes";

export function gatewayProviderOptionsForModel(
  model: LanguageModel | ImageModel,
  feature: AiGatewayFeature,
  tags?: AiGatewayTags,
): GatewayTaggedProviderOptions | undefined {
  configureAiModelUsage(model as LanguageModel, { feature, ...tags });
  const needsGatewayTags =
    typeof model !== "string" &&
    ((model as { provider?: unknown }).provider === "gateway" ||
      platformAnthropicFundedModels.has(model as object) ||
      modelUsageContexts.get(model as object)?.provider ===
        PLATFORM_ANTHROPIC_USAGE_PROVIDER);
  if (!needsGatewayTags) {
    return undefined;
  }

  const gatewayTags: string[] = [feature];
  const systemFeature = isSystemAiFeature(feature);
  if (systemFeature) gatewayTags.push(INCLUDED_WITH_HYPERTASK_GATEWAY_TAG);
  if (tags?.teamId) gatewayTags.push(`team:${tags.teamId}`);
  if (tags?.projectId != null) gatewayTags.push(`board:${tags.projectId}`);
  if (!systemFeature && tags?.userId != null) {
    gatewayTags.push(`user:${tags.userId}`);
  }

  return {
    gateway: {
      tags: gatewayTags,
    },
  };
}

export function mergeAiProviderOptions(
  ...providerOptions: Array<AiProviderOptions | undefined>
): AiProviderOptions | undefined {
  const merged: AiProviderOptions = {};

  for (const options of providerOptions) {
    if (!options) continue;
    for (const [provider, providerValues] of Object.entries(options)) {
      merged[provider] = {
        ...(merged[provider] ?? {}),
        ...providerValues,
      };
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function providerOptionsForAiModel(
  model: LanguageModel,
  feature: AiGatewayFeature,
  tags?: AiGatewayTags,
  modelOption?: TAiModelOption | null,
): AiProviderOptions | undefined {
  return mergeAiProviderOptions(
    gatewayProviderOptionsForModel(model, feature, tags),
    modelOption?.providerOptions,
  );
}
