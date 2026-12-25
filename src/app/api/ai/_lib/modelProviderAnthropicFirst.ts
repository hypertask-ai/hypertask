import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import {
  classifySafeProviderError,
  createFundingAnthropicLanguageModel,
  isPaidVercelGatewayFallbackAllowed,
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

const DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE =
  "Direct Anthropic AI credit is unavailable and paid Vercel Gateway fallback is disabled";

export function createHypertaskGatewayAnthropicFirstMiddleware(
  modelSlug: string,
  gatewayApiKey: string,
  fundingSource: "managed" | "shared",
  runtimeProvider: RuntimeProvider,
): LanguageModelMiddleware {
  const directModelId = toDirectAnthropicModelId(modelSlug);
  const reportDirectError = async (error: unknown) => {
    const errorClass = classifySafeProviderError(error);
    if (errorClass === "credit_exhausted") await recordAnthropicCreditExhausted();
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
      const allowPaidGateway = isPaidVercelGatewayFallbackAllowed();
      const direct = await tryDirect();
      if (!direct) {
        if (!allowPaidGateway) throw new Error(DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE);
        runtimeProvider.provider = "gateway";
        return doGenerate();
      }
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      let result: Awaited<ReturnType<typeof direct.doGenerate>>;
      try {
        result = await direct.doGenerate(params);
      } catch (error) {
        if (params.abortSignal?.aborted) throw error;
        await reportDirectError(error);
        if (!allowPaidGateway) throw new Error(DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE);
        runtimeProvider.provider = "gateway";
        return doGenerate();
      }
      const failure = failedFinishReason(result);
      if (!failure) return result;
      await reportDirectError(failure);
      if (params.abortSignal?.aborted) return result;
      await recordReplacedDirectUsage(directModelId, result.usage, runtimeProvider.usageContext);
      if (!allowPaidGateway) throw new Error(DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE);
      runtimeProvider.provider = "gateway";
      return doGenerate();
    },
    wrapStream: async ({ doStream, params }) => {
      const direct = await tryDirect();
      if (!direct) {
        if (!isPaidVercelGatewayFallbackAllowed()) throw new Error(DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE);
        runtimeProvider.provider = "gateway";
        return doStream();
      }
      runtimeProvider.provider = PLATFORM_ANTHROPIC_USAGE_PROVIDER;
      runtimeProvider.modelId = undefined;
      return wrapAnthropicStreamWithFallback(
        () => direct.doStream(params),
        () => {
          if (!isPaidVercelGatewayFallbackAllowed()) throw new Error(DIRECT_ANTHROPIC_UNAVAILABLE_MESSAGE);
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
