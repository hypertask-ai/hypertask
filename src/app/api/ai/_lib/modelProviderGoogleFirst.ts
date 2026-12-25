import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import {
  classifySafeProviderError,
  createFundingGoogleLanguageModel,
  isPaidVercelGatewayFallbackAllowed,
  reportAiFundingIncident,
} from "@/app/api/ai/_lib/aiFunding";
import { isGoogleCreditExhaustedCooldownActive, PLATFORM_GOOGLE_USAGE_PROVIDER, platformGoogleApiKey } from "./modelProviderGoogleCredit";
import { failedFinishReason, wrapAnthropicStreamWithFallback } from "./modelProviderStream";
import type { RuntimeProvider } from "./modelProviderTypes";
import { recordReplacedDirectUsage } from "./modelProviderUsage";

function directGoogleParams(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const thinking = params.providerOptions?.google?.thinkingConfig as
    | { thinkingLevel?: string; thinkingBudget?: number }
    | undefined;
  const effort = thinking?.thinkingBudget === 0 ? "none" : thinking?.thinkingLevel;
  return {
    ...params,
    providerOptions: effort ? { openai: { reasoningEffort: effort } } : {},
  };
}

export function createHypertaskGatewayGoogleFirstMiddleware(
  modelSlug: string,
  directModelId: string,
  fundingSource: "managed" | "shared",
  runtimeProvider: RuntimeProvider,
): LanguageModelMiddleware {
  const canFallback = () =>
    isPaidVercelGatewayFallbackAllowed() || Boolean(runtimeProvider.usageContext?.autoTokenPassModels?.length);
  const reportDirectError = (error: unknown) => {
    void reportAiFundingIncident({
      cause: "google_error",
      provider: "google",
      fundingSource,
      errorClass: classifySafeProviderError(error),
    });
  };
  const recordReplaced = (usage: Parameters<typeof recordReplacedDirectUsage>[1]) =>
    recordReplacedDirectUsage(modelSlug, usage, runtimeProvider.usageContext, PLATFORM_GOOGLE_USAGE_PROVIDER);
  const startDirect = async () => {
    runtimeProvider.modelId = undefined;
    runtimeProvider.provider = "gateway";
    const apiKey = platformGoogleApiKey();
    if (!apiKey) return null;
    if (await isGoogleCreditExhaustedCooldownActive()) {
      void reportAiFundingIncident({ cause: "google_credit_exhausted", provider: "google", fundingSource });
      if (canFallback()) return null;
      runtimeProvider.provider = PLATFORM_GOOGLE_USAGE_PROVIDER;
      throw new Error("Direct Google Gemini credit is exhausted and paid gateway fallback is disabled");
    }
    runtimeProvider.provider = PLATFORM_GOOGLE_USAGE_PROVIDER;
    return createFundingGoogleLanguageModel(directModelId, apiKey) as LanguageModelV4;
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      const direct = await startDirect();
      if (!direct) return doGenerate();
      try {
        const result = await direct.doGenerate(directGoogleParams(params));
        const failure = failedFinishReason(result);
        if (!failure) return result;
        reportDirectError(failure);
        if (params.abortSignal?.aborted || !canFallback()) return result;
        await recordReplaced(result.usage);
      } catch (error) {
        if (params.abortSignal?.aborted) throw error;
        reportDirectError(error);
        if (!canFallback()) throw error;
      }
      runtimeProvider.provider = "gateway";
      return doGenerate();
    },
    wrapStream: async ({ doStream, params }) => {
      const direct = await startDirect();
      if (!direct) return doStream();
      return wrapAnthropicStreamWithFallback(
        () => direct.doStream(directGoogleParams(params)),
        () => {
          runtimeProvider.provider = "gateway";
          return doStream();
        },
        reportDirectError,
        canFallback,
        () => Boolean(params.abortSignal?.aborted),
        (chunk) => recordReplaced(chunk.type === "finish" ? chunk.usage : undefined),
      );
    },
  };
}
