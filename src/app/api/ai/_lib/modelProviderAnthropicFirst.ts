import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import {
  classifySafeProviderError,
  createFundingAnthropicLanguageModel,
  isPlatformAnthropicCredential,
  PLATFORM_ANTHROPIC_USAGE_PROVIDER,
  recordAnthropicCreditExhausted,
  reportAiFundingIncident,
  resolveHypertaskAnthropicCredential,
  toDirectAnthropicModelId,
} from "@/app/api/ai/_lib/aiFunding";
import { failedFinishReason, wrapAnthropicStreamWithFallback } from "./modelProviderStream";
import type { RuntimeProvider } from "./modelProviderTypes";
import { recordReplacedDirectUsage } from "./modelProviderUsage";

export function createHypertaskGatewayAnthropicFirstMiddleware(
  modelSlug: string,
  gatewayApiKey: string,
  fundingSource: "managed" | "shared",
  runtimeProvider: RuntimeProvider,
): LanguageModelMiddleware {
  const directModelId = toDirectAnthropicModelId(modelSlug);
  const reportDirectError = (error: unknown) => {
    const errorClass = classifySafeProviderError(error);
    if (errorClass === "credit_exhausted") void recordAnthropicCreditExhausted();
    void reportAiFundingIncident({
      cause: "anthropic_error",
      provider: "anthropic",
      fundingSource,
      errorClass,
    });
  };
  const tryDirect = async () => {
    const resolved = await resolveHypertaskAnthropicCredential({
      fallbackGatewayApiKey: gatewayApiKey,
      gatewayFundingSource: fundingSource,
    });
    if (resolved.route !== "hypertask-anthropic" || !isPlatformAnthropicCredential(resolved.credential)) {
      return null;
    }
    const directModel = createFundingAnthropicLanguageModel(
      directModelId,
      resolved.credential.apiKey,
    );
    return directModel as ReturnType<typeof wrapLanguageModel>;
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      const direct = await tryDirect();
      if (!direct) {
        runtimeProvider.provider = "gateway";
        return doGenerate();
      }
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      try {
        const result = await direct.doGenerate(params);
        const failure = failedFinishReason(result);
        if (!failure) return result;
        reportDirectError(failure);
        if (params.abortSignal?.aborted) return result;
        await recordReplacedDirectUsage(directModelId, result.usage, runtimeProvider.usageContext);
        runtimeProvider.provider = "gateway";
        return doGenerate();
      } catch (error) {
        if (params.abortSignal?.aborted) throw error;
        runtimeProvider.provider = "gateway";
        reportDirectError(error);
        return doGenerate();
      }
    },
    wrapStream: async ({ doStream, params }) => {
      const direct = await tryDirect();
      if (!direct) {
        runtimeProvider.provider = "gateway";
        return doStream();
      }
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      return wrapAnthropicStreamWithFallback(
        () => direct.doStream(params),
        () => {
          runtimeProvider.provider = "gateway";
          return doStream();
        },
        reportDirectError,
        () => true,
        () => Boolean(params.abortSignal?.aborted),
        (chunk) => recordReplacedDirectUsage(directModelId, chunk.type === "finish" ? chunk.usage : undefined, runtimeProvider.usageContext),
      );
    },
  };
}
