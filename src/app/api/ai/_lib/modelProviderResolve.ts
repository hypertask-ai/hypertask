import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import {
  createFundingAnthropicLanguageModel,
  createFundingOpenAiLanguageModel,
  createFundingOpenRouterLanguageModel,
  isBasetenCredential,
  isPlatformAnthropicCredential,
  isVercelAiGatewayKey,
  PLATFORM_ANTHROPIC_USAGE_PROVIDER,
  toDirectAnthropicModelId,
  toGatewayAnthropicModelSlug,
  type AiModelCredential,
} from "@/app/api/ai/_lib/aiFunding";
import { fetchWithoutBrotli } from "@/lib/net/fetchWithoutBrotli";
import {
  getAiModelDefinition,
  isHaiku45Model,
  resolveHaikuModelId,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import { BASETEN_BYOK_PROVIDER, BASETEN_MODEL_SLUGS, getAiProviderInfo, type TAiProviderKey } from "@/lib/aiProviders";
import { isCustomEndpointConfig, normalizeCustomEndpointConfig } from "@/lib/ai/customEndpoint";
import {
  createDirectAnthropicWithGatewayFallbackMiddleware,
  fundedAllowanceMiddleware,
  fundedAllowanceUsd,
  gatewayLanguageModel,
  gatewayProviderSlug,
  resolveUntracedGatewayModel,
} from "./modelProviderGateway";
import { allowanceFundedModels, runtimeProviderOverrides } from "./modelProviderState";
import { traceLanguageModel } from "./modelProviderTracing";
import {
  AiGatewayKeyRequiredError,
  type ModelProviderId,
  type RuntimeProvider,
} from "./modelProviderTypes";

function resolveUntracedAiModel(
  provider: ModelProviderId,
  modelId: string,
  byokCredential?: AiModelCredential,
  modelOption?: TAiModelOption,
  directProvider?: TAiProviderKey,
): LanguageModel {
  const model = modelId.trim();
  if (!model) {
    throw new Error("AI model id is required");
  }

  if (process.env.HT_PREMERGE_AI_STUB === "1" || process.env.HT_PREMERGE_QUEUE_STUB === "1") {
    const { createPremergeLanguageModel } = require("./premergeModel") as typeof import("./premergeModel");
    const stub = createPremergeLanguageModel(model);
    if (stub) return stub;
  }

  if (isPlatformAnthropicCredential(byokCredential)) {
    const directModelId = toDirectAnthropicModelId(model, modelOption);
    const directModel = createFundingAnthropicLanguageModel(
      directModelId,
      byokCredential.apiKey,
    );
    const runtimeProvider: RuntimeProvider = {
      provider: PLATFORM_ANTHROPIC_USAGE_PROVIDER,
    };
    const fallbackGatewayKey = byokCredential.fallbackGatewayApiKey;
    const fundingSource = byokCredential.gatewayFundingSource;
    const middlewares: LanguageModelMiddleware[] = [];
    if (fallbackGatewayKey && fundingSource) {
      middlewares.push(
        fundedAllowanceMiddleware(
          fundingSource,
          fallbackGatewayKey,
          toGatewayAnthropicModelSlug(directModelId, modelOption),
        ),
      );
    }
    middlewares.push(
      createDirectAnthropicWithGatewayFallbackMiddleware(
        directModelId,
        byokCredential,
        runtimeProvider,
        modelOption,
      ),
    );
    const wrapped = wrapLanguageModel({
      model: directModel as Parameters<typeof wrapLanguageModel>[0]["model"],
      middleware: middlewares,
    });
    runtimeProviderOverrides.set(wrapped, runtimeProvider);
    if (fallbackGatewayKey && fundingSource) {
      allowanceFundedModels.set(wrapped, fundedAllowanceUsd(fundingSource));
    }
    return wrapped;
  }

  if (isBasetenCredential(byokCredential)) {
    const slug = BASETEN_MODEL_SLUGS[byokCredential.modelKey];
    if (!slug || modelOption?.modelKey !== byokCredential.modelKey || modelOption.model !== model) {
      throw new Error("Baseten credential does not match the selected model");
    }
    return createFundingOpenAiLanguageModel(slug, {
      apiKey: byokCredential.apiKey,
      baseURL: BASETEN_BYOK_PROVIDER.openAiCompatibleBaseUrl,
      useChat: true,
    });
  }

  const byokApiKey =
    typeof byokCredential === "string" ? byokCredential : undefined;

  if (provider === "gateway") {
    if (model === "deepseek/deepseek-v4.1-flash-1017-fast") {
      return resolveUntracedGatewayModel(model, byokApiKey);
    }
    const directApiKey = byokApiKey?.trim();
    if (directApiKey && !isVercelAiGatewayKey(directApiKey)) {
      const definition = modelOption
        ? getAiModelDefinition(modelOption.modelKey)
        : undefined;
      const definitionProvider =
        definition?.provider === "custom" ? undefined : definition?.provider;
      const providerInfo = getAiProviderInfo(
        definitionProvider ?? directProvider ?? "openai",
      );
      if (!providerInfo?.openAiCompatibleBaseUrl) {
        throw new Error(
          `Direct BYOK routing is not configured for "${modelOption?.modelKey ?? model}".`,
        );
      }

      const providerSeparator = model.indexOf("/");
      const directModel =
        modelOption?.directModel ??
        (providerSeparator >= 0 ? model.slice(providerSeparator + 1) : model);
      return createFundingOpenAiLanguageModel(directModel, {
        apiKey: directApiKey,
        baseURL: providerInfo.openAiCompatibleBaseUrl,
        useChat: true,
      });
    }
    return resolveUntracedGatewayModel(model, byokApiKey);
  }

  const directApiKey = byokApiKey?.trim() || undefined;
  const gatewaySlug = gatewayProviderSlug(provider);
  const gatewayModel = gatewaySlug ? `${gatewaySlug}/${model}` : model;

  if (isVercelAiGatewayKey(directApiKey)) {
    return gatewayLanguageModel(gatewayModel, directApiKey);
  }

  if (!directApiKey && gatewaySlug) {
    throw new AiGatewayKeyRequiredError(
      `A dedicated team AI Gateway key or direct BYOK key is required for ${provider} text inference.`,
    );
  }

  switch (provider) {
    case "claude":
      return createFundingAnthropicLanguageModel(model, directApiKey ?? "");
    case "openai":
      return createFundingOpenAiLanguageModel(model, {
        apiKey: directApiKey ?? "",
      });
    case "openrouter":
      return createFundingOpenRouterLanguageModel(model, directApiKey ?? "");
    case "custom": {
      if (!isCustomEndpointConfig(byokCredential)) {
        throw new Error("A complete custom endpoint is required");
      }
      const customEndpoint = normalizeCustomEndpointConfig(byokCredential);
      return createFundingOpenAiLanguageModel(customEndpoint.modelId, {
        apiKey: customEndpoint.apiKey,
        baseURL: customEndpoint.baseUrl,
        fetch: fetchWithoutBrotli,
        useChat: true,
      });
    }
  }
}

export function resolveAiModel(
  provider: ModelProviderId,
  modelId: string,
  byokCredential?: AiModelCredential,
  modelOption?: TAiModelOption,
  directProvider?: TAiProviderKey,
): LanguageModel {
  const persistedModelId = isCustomEndpointConfig(byokCredential) ? byokCredential.modelId : modelId;
  return traceLanguageModel(
    resolveUntracedAiModel(provider, modelId, byokCredential, modelOption, directProvider),
    aiUsageProviderForCredential(provider, byokCredential, modelOption, directProvider),
    { provider, modelId, credential: byokCredential, modelOption, directProvider },
    isHaiku45Model(persistedModelId)
      ? () => resolveAiModel(
          provider,
          provider === "claude"
            ? isVercelAiGatewayKey(byokCredential) ? "claude-haiku-5.5" : "claude-haiku-5-5"
            : resolveHaikuModelId(modelId, true),
          isCustomEndpointConfig(byokCredential)
            ? { ...byokCredential, modelId: resolveHaikuModelId(persistedModelId, true) }
            : byokCredential,
          modelOption ? { ...modelOption, directModel: "claude-haiku-5-5" } : undefined,
          directProvider,
        )
      : undefined,
  );
}

export function aiUsageProviderForCredential(
  provider: ModelProviderId,
  credential?: AiModelCredential,
  modelOption?: TAiModelOption,
  directProvider?: TAiProviderKey,
) {
  if (isPlatformAnthropicCredential(credential)) return PLATFORM_ANTHROPIC_USAGE_PROVIDER;
  if (isBasetenCredential(credential)) return "byok:baseten";
  if (isCustomEndpointConfig(credential)) return "byok:custom";
  if (typeof credential !== "string" || isVercelAiGatewayKey(credential)) {
    return provider;
  }

  const definition = modelOption
    ? getAiModelDefinition(modelOption.modelKey)
    : undefined;
  const definitionProvider =
    definition?.provider === "custom"
      ? undefined
      : (definition?.provider ?? directProvider);
  const providerInfo = definitionProvider
    ? getAiProviderInfo(definitionProvider)
    : undefined;
  return `byok:${providerInfo?.byokKey ?? provider}`;
}
