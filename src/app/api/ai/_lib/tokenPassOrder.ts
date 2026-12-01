import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import { HTPR_9732_TOKEN_PASS_ORDER_FLAG } from "@/lib/flags/definitions/htpr-9732-token-pass-order";
import { resolveTeamProviderEnabled } from "@/lib/aiProviders";
import { createFundingGatewayLanguageModel, reportAiFundingIncident } from "@/app/api/ai/_lib/aiFunding";
import { failedFinishReason, wrapFundingStreamWithFallback } from "./fundingStreamFallback";

const TOKEN_PASS_MODELS = [
  { provider: "deepseek", model: "deepseek/deepseek-v4.1-flash" },
  { provider: "zhipu", model: "zai/glm-5.3-flash" },
] as const;

type FundingRuntime = {
  provider?: string;
  modelId?: string;
  usageContext?: {
    autoTokenPassModels?: readonly string[];
    userId?: number | null;
    teamId?: string | null;
    feature?: string | null;
  };
};

export function tokenPassModelsForSettings(settings: unknown): string[] {
  return TOKEN_PASS_MODELS
    .filter(({ provider }) => resolveTeamProviderEnabled(settings, provider))
    .map(({ model }) => model);
}

export function createTokenPassFallbackMiddleware(
  gatewayApiKey: string,
  fundingSource: "managed" | "shared",
  runtime: FundingRuntime,
): LanguageModelMiddleware {
  const enabledModels = async () => {
    const context = runtime.usageContext;
    const userId = context?.userId;
    if (!context?.autoTokenPassModels || !userId) return null;
    const enabled = await import("@/lib/flags")
      .then(({ isFeatureEnabled }) => isFeatureEnabled(HTPR_9732_TOKEN_PASS_ORDER_FLAG, userId))
      .catch(() => false);
    return enabled ? context.autoTokenPassModels : null;
  };
  const reportPaidFallback = () => {
    runtime.provider = "gateway";
    runtime.modelId = undefined;
    console.error("[ai-funding] Auto fell back to paid Vercel Gateway", {
      cause: "token_pass_unavailable",
      fundingSource,
      teamId: runtime.usageContext?.teamId ?? null,
      feature: runtime.usageContext?.feature ?? null,
    });
    void reportAiFundingIncident({
      cause: "token_pass_unavailable",
      provider: "gateway",
      fundingSource,
      teamId: runtime.usageContext?.teamId,
      feature: runtime.usageContext?.feature,
    });
  };
  const tokenParams = (params: LanguageModelV4CallOptions) => ({
    ...params,
    tools: params.tools?.filter((tool) => tool.type !== "provider"),
    providerOptions: {
      gateway: {
        ...(params.providerOptions?.gateway?.tags ? { tags: params.providerOptions.gateway.tags } : {}),
        only: ["token-pass"],
      },
    },
  });
  return {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      runtime.modelId = undefined;
      const models = await enabledModels();
      if (models === null || params.abortSignal?.aborted) return doGenerate();
      for (const modelId of models) {
        runtime.provider = "gateway";
        runtime.modelId = modelId;
        try {
          const model = createFundingGatewayLanguageModel(modelId, gatewayApiKey) as LanguageModelV4;
          const result = await model.doGenerate(tokenParams(params));
          if (!failedFinishReason(result)) return result;
        } catch (error) {
          if (params.abortSignal?.aborted) throw error;
        }
        if (params.abortSignal?.aborted) throw params.abortSignal.reason;
      }
      reportPaidFallback();
      return doGenerate();
    },
    wrapStream: async ({ doStream, params }) => {
      runtime.modelId = undefined;
      const models = await enabledModels();
      if (models === null || params.abortSignal?.aborted) return doStream();
      const next = async (index: number): Promise<Awaited<ReturnType<LanguageModelV4["doStream"]>>> => {
        if (index === models.length) {
          reportPaidFallback();
          return doStream();
        }
        const modelId = models[index];
        runtime.provider = "gateway";
        runtime.modelId = modelId;
        return wrapFundingStreamWithFallback(
          () => {
            const model = createFundingGatewayLanguageModel(modelId, gatewayApiKey) as LanguageModelV4;
            return model.doStream(tokenParams(params));
          },
          () => next(index + 1),
          () => {},
          () => true,
          () => Boolean(params.abortSignal?.aborted),
          async () => {},
        );
      };
      return next(0);
    },
  };
}
