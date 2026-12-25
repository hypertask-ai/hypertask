import {
  wrapImageModel,
  wrapLanguageModel,
  type ImageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";
import {
  classifyGatewayFailureCause,
  classifySafeProviderError,
  createFundingGatewayImageModel,
  createFundingGatewayLanguageModel,
  isAnthropicModelId,
  isPaidVercelGatewayFallbackAllowed,
  isVercelAiGatewayKey,
  PLATFORM_ANTHROPIC_USAGE_PROVIDER,
  recordAnthropicCreditExhausted,
  reportAiFundingIncident,
  toGatewayAnthropicModelSlug,
  type GatewayFundingSource,
  type PlatformAnthropicCredential,
} from "@/app/api/ai/_lib/aiFunding";
import {
  createImageAllowanceMiddleware,
  createSharedAllowanceMiddleware,
  gatewayCatalogModelSlug,
  sharedAiAllowanceErrorMessage,
} from "@/app/api/ai/_lib/sharedAllowance";
import { FREE_TEAM_AI_ALLOWANCE_USD, PAID_TEAM_AI_ALLOWANCE_USD } from "@/lib/aiAllowancePolicy";
import { isHaiku45Model, resolveHaikuModelId, type TAiModelOption } from "@/lib/aiModelOptions";
import { createTokenPassFallbackMiddleware } from "./tokenPassFallback";
import { PLATFORM_GOOGLE_USAGE_PROVIDER, toDirectGoogleModelId } from "./modelProviderGoogleCredit";
import { createHypertaskGatewayAnthropicFirstMiddleware } from "./modelProviderAnthropicFirst";
import { createHypertaskGatewayGoogleFirstMiddleware } from "./modelProviderGoogleFirst";
import { allowanceFundedModels, runtimeProviderOverrides } from "./modelProviderState";
import { createGatewayFailureReportingMiddleware, failedFinishReason, wrapAnthropicStreamWithFallback } from "./modelProviderStream";
import { traceLanguageModel } from "./modelProviderTracing";
import { recordReplacedDirectUsage } from "./modelProviderUsage";
import { AiGatewayKeyRequiredError, type ModelProviderId, type RuntimeProvider } from "./modelProviderTypes";

function aiGatewayEnabledValue() {
  return process.env.AI_GATEWAY_ENABLED?.trim().toLowerCase();
}

function defaultGatewayApiKey() {
  return process.env.AI_GATEWAY_API_KEY?.trim() || undefined;
}

const managedGatewayKeys = new Set<string>();

export function registerManagedGatewayKey(apiKey: string) {
  const normalized = apiKey.trim();
  if (isVercelAiGatewayKey(normalized)) managedGatewayKeys.add(normalized);
}

export function gatewayFundingSourceForApiKey(
  apiKey: string,
): GatewayFundingSource {
  const normalized = apiKey.trim();
  if (normalized === defaultGatewayApiKey()) return "shared";
  if (managedGatewayKeys.has(normalized)) return "managed";
  return "customer";
}

export function fundedAllowanceUsd(fundingSource: "managed" | "shared") {
  return fundingSource === "shared"
    ? FREE_TEAM_AI_ALLOWANCE_USD
    : PAID_TEAM_AI_ALLOWANCE_USD;
}

export function fundedAllowanceMiddleware(
  fundingSource: "managed" | "shared",
  gatewayApiKey: string | undefined,
  modelSlug: string,
  runtimeProvider?: RuntimeProvider,
): LanguageModelMiddleware {
  return createSharedAllowanceMiddleware({
    allowanceUsd: fundedAllowanceUsd(fundingSource),
    fundingSource,
    resolvePolicy: async (teamId) => {
      const { resolveTeamAllowancePolicy } = await import("./planAllowancePolicy");
      return resolveTeamAllowancePolicy(teamId, fundingSource);
    },
    freeAutomaticLimits: fundingSource === "shared"
      ? async (teamId) => (await import("./planAllowancePolicy")).freeAutomaticAiLimitsEnabled(teamId)
      : undefined,
    gatewayApiKey,
    modelSlug,
    isDirectAnthropic: runtimeProvider
      ? () => runtimeProvider.provider === PLATFORM_ANTHROPIC_USAGE_PROVIDER ||
        runtimeProvider.provider === PLATFORM_GOOGLE_USAGE_PROVIDER
      : undefined,
  });
}

const PAID_GATEWAY_DISABLED_MESSAGE =
  "Paid Vercel AI Gateway is disabled; set HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK=true to allow paid fallback";

function isTokenPassOnly(only: unknown): boolean {
  return Array.isArray(only) && only.length === 1 && only[0] === "token-pass";
}

export function createPaidGatewayBlockMiddleware(
  fundingSource: "managed" | "shared",
  runtimeProvider?: RuntimeProvider,
): LanguageModelMiddleware {
  const assertPaidGatewayAllowed = () => {
    if (isPaidVercelGatewayFallbackAllowed()) return;
    void reportAiFundingIncident({
      cause: "paid_gateway_disabled",
      provider: "gateway",
      fundingSource,
      teamId: runtimeProvider?.usageContext?.teamId ?? null,
      feature: runtimeProvider?.usageContext?.feature ?? null,
    });
    throw new Error(PAID_GATEWAY_DISABLED_MESSAGE);
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      if (!isTokenPassOnly(params.providerOptions?.gateway?.only)) assertPaidGatewayAllowed();
      return doGenerate();
    },
    wrapStream: async ({ doStream, params }) => {
      if (!isTokenPassOnly(params.providerOptions?.gateway?.only)) assertPaidGatewayAllowed();
      return doStream();
    },
  };
}

export function createDirectAnthropicWithGatewayFallbackMiddleware(
  modelId: string,
  credential: PlatformAnthropicCredential,
  runtimeProvider: RuntimeProvider,
  modelOption?: TAiModelOption,
): LanguageModelMiddleware {
  const gatewaySlug = toGatewayAnthropicModelSlug(modelId, modelOption);
  const reportDirectError = async (error: unknown) => {
    const errorClass = classifySafeProviderError(error);
    if (errorClass === "credit_exhausted") await recordAnthropicCreditExhausted();
    void reportAiFundingIncident({
      cause: "anthropic_error",
      provider: "anthropic",
      fundingSource: credential.gatewayFundingSource ?? "platform",
      errorClass,
    });
  };
  const allowGatewayFallback = () =>
    Boolean(credential.fallbackGatewayApiKey) &&
    (isPaidVercelGatewayFallbackAllowed() ||
      Boolean(runtimeProvider.usageContext?.autoTokenPassModels?.length));
  const fallbackModel = () => {
    runtimeProvider.provider = "gateway";
    return gatewayLanguageModel(gatewaySlug, credential.fallbackGatewayApiKey!, false, false, runtimeProvider) as ReturnType<typeof wrapLanguageModel>;
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      let result: Awaited<ReturnType<typeof doGenerate>>;
      try {
        result = await doGenerate();
      } catch (error) {
        if (params.abortSignal?.aborted) throw error;
        await reportDirectError(error);
        if (!allowGatewayFallback()) throw error;
        return fallbackModel().doGenerate(params);
      }
      const failure = failedFinishReason(result);
      if (!failure) return result;
      await reportDirectError(failure);
      if (params.abortSignal?.aborted || !allowGatewayFallback()) return result;
      await recordReplacedDirectUsage(modelId, result.usage, runtimeProvider.usageContext);
      return fallbackModel().doGenerate(params);
    },
    wrapStream: async ({ doStream, params }) => {
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      return wrapAnthropicStreamWithFallback(
        doStream,
        () => fallbackModel().doStream(params),
        reportDirectError,
        allowGatewayFallback,
        () => Boolean(params.abortSignal?.aborted),
        (chunk) => recordReplacedDirectUsage(modelId, chunk.type === "finish" ? chunk.usage : undefined, runtimeProvider.usageContext),
      );
    },
  };
}

export function gatewayLanguageModel(
  modelSlug: string,
  gatewayApiKey: string,
  preferDirectAnthropic = true,
  enforceAllowance = true,
  runtimeProvider: RuntimeProvider = {},
) {
  const catalogSlug = gatewayCatalogModelSlug(modelSlug);
  const model = createFundingGatewayLanguageModel(catalogSlug, gatewayApiKey);
  const fundingSource = gatewayFundingSourceForApiKey(gatewayApiKey);
  if (fundingSource === "customer") return model;
  const middlewares: LanguageModelMiddleware[] = [];
  if (enforceAllowance) {
    middlewares.push(
      fundedAllowanceMiddleware(fundingSource, gatewayApiKey, modelSlug, runtimeProvider),
    );
  }
  if (preferDirectAnthropic && isAnthropicModelId(catalogSlug)) {
    middlewares.push(
      createHypertaskGatewayAnthropicFirstMiddleware(catalogSlug, gatewayApiKey, fundingSource, runtimeProvider),
    );
  }
  const directGoogleModelId = toDirectGoogleModelId(catalogSlug);
  if (directGoogleModelId) {
    middlewares.push(
      createHypertaskGatewayGoogleFirstMiddleware(catalogSlug, directGoogleModelId, fundingSource, runtimeProvider),
    );
  }
  middlewares.push(
    createTokenPassFallbackMiddleware(gatewayApiKey, fundingSource, runtimeProvider, wrapAnthropicStreamWithFallback),
    createPaidGatewayBlockMiddleware(fundingSource, runtimeProvider),
    createGatewayFailureReportingMiddleware(fundingSource),
  );
  const funded = wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    providerId: "gateway",
    middleware: middlewares,
  });
  allowanceFundedModels.set(funded, fundedAllowanceUsd(fundingSource));
  runtimeProviderOverrides.set(funded, runtimeProvider);
  return funded;
}

function gatewayImageModel(modelSlug: string, gatewayApiKey: string) {
  const catalogSlug = gatewayCatalogModelSlug(modelSlug);
  const model = createFundingGatewayImageModel(catalogSlug, gatewayApiKey);
  const fundingSource = gatewayFundingSourceForApiKey(gatewayApiKey);
  return fundingSource !== "customer"
    ? wrapImageModel({
        model: model as Parameters<typeof wrapImageModel>[0]["model"],
        providerId: "gateway",
        middleware: [
          createImageAllowanceMiddleware({
            fundingSource,
            resolvePolicy: async (teamId) => {
              const { resolveTeamAllowancePolicy } = await import("./planAllowancePolicy");
              return resolveTeamAllowancePolicy(teamId, fundingSource);
            },
            allowanceUsd:
              fundingSource === "shared"
                ? FREE_TEAM_AI_ALLOWANCE_USD
                : PAID_TEAM_AI_ALLOWANCE_USD,
            gatewayApiKey,
            modelSlug,
          }),
          {
            specificationVersion: "v4",
            wrapGenerate: async ({ doGenerate, params }) => {
              try {
                return await doGenerate();
              } catch (error) {
                if (!params.abortSignal?.aborted && !sharedAiAllowanceErrorMessage(error)) {
                  void reportAiFundingIncident({
                    cause: classifyGatewayFailureCause(error),
                    provider: "gateway",
                    fundingSource,
                    errorClass: classifySafeProviderError(error),
                  });
                }
                throw error;
              }
            },
          },
        ],
      })
    : model;
}

export function isAiGatewayEnabled() {
  const value = aiGatewayEnabledValue();
  if (value === "false") return false;
  if (value === "true" || value === "1" || value === "yes" || value === "on") {
    return true;
  }
  return Boolean(defaultGatewayApiKey());
}

export function gatewayProviderSlug(provider: ModelProviderId) {
  return provider === "claude" ? "anthropic" : provider === "openai" ? "openai" : null;
}

export function resolveGatewayModel(modelSlug: string, gatewayApiKey?: string): LanguageModel {
  return traceLanguageModel(
    resolveUntracedGatewayModel(modelSlug, gatewayApiKey),
    "gateway",
    { provider: "gateway", modelId: modelSlug },
    isHaiku45Model(modelSlug)
      ? () => resolveGatewayModel(resolveHaikuModelId(modelSlug, true), gatewayApiKey)
      : undefined,
  );
}

export function resolveUntracedGatewayModel(
  modelSlug: string,
  gatewayApiKey?: string,
): LanguageModel {
  if (process.env.HT_PREMERGE_AI_STUB === "1" || process.env.HT_PREMERGE_QUEUE_STUB === "1") {
    const { createPremergeLanguageModel } = require("./premergeModel") as typeof import("./premergeModel");
    const stub = createPremergeLanguageModel(modelSlug);
    if (stub) return stub;
  }

  const teamKey = isVercelAiGatewayKey(gatewayApiKey)
    ? gatewayApiKey?.trim()
    : undefined;
  if (teamKey) {
    return gatewayLanguageModel(modelSlug, teamKey);
  }

  throw new AiGatewayKeyRequiredError(
    `A dedicated team AI Gateway key is required to run "${modelSlug}".`,
  );
}

export function resolveGatewayImageModel(
  modelSlug: string,
  gatewayApiKey?: string,
): ImageModel {
  const teamKey = isVercelAiGatewayKey(gatewayApiKey)
    ? gatewayApiKey?.trim()
    : undefined;
  if (teamKey) {
    return gatewayImageModel(modelSlug, teamKey);
  }

  throw new AiGatewayKeyRequiredError(
    `A dedicated team AI Gateway key is required to run "${modelSlug}".`,
  );
}
