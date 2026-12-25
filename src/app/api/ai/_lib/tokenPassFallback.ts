import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import { createFundingGatewayLanguageModel, isPaidVercelGatewayFallbackAllowed, reportAiFundingIncident } from "@/app/api/ai/_lib/aiFunding";
import type { RuntimeProvider, wrapAnthropicStreamWithFallback } from "./modelProvider";

export function createTokenPassFallbackMiddleware(
  gatewayApiKey: string,
  fundingSource: "managed" | "shared",
  runtime: RuntimeProvider,
  wrapStream: typeof wrapAnthropicStreamWithFallback,
): LanguageModelMiddleware {
  const enabledModels = async () => {
    const context = runtime.usageContext;
    const userId = context?.userId;
    if (!context?.autoTokenPassModels || !userId) return null;
    return context.autoTokenPassModels;
  };
  const reportPaidFallback = () => {
    runtime.provider = "gateway";
    runtime.modelId = undefined;
    const incident = {
      cause: "token_pass_unavailable",
      provider: "gateway",
      fundingSource,
      teamId: runtime.usageContext?.teamId ?? null,
      feature: runtime.usageContext?.feature ?? null,
    } as const;
    console.error("[ai-funding] Auto fell back to paid Vercel Gateway", incident);
    void reportAiFundingIncident(incident);
  };
  const fallThroughToPaidGateway = () => {
    reportPaidFallback();
    if (!isPaidVercelGatewayFallbackAllowed()) {
      throw new Error("No free AI route is available and paid Vercel Gateway fallback is disabled");
    }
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
          if (result.finishReason?.unified !== "error") return result;
        } catch (error) {
          if (params.abortSignal?.aborted) throw error;
        }
        if (params.abortSignal?.aborted) throw params.abortSignal.reason;
      }
      fallThroughToPaidGateway();
      return doGenerate();
    },
    wrapStream: async ({ doStream, params }) => {
      runtime.modelId = undefined;
      const models = await enabledModels();
      if (models === null || params.abortSignal?.aborted) return doStream();
      const next = async (index: number): Promise<Awaited<ReturnType<LanguageModelV4["doStream"]>>> => {
        if (index === models.length) {
          fallThroughToPaidGateway();
          return doStream();
        }
        const modelId = models[index];
        runtime.provider = "gateway";
        runtime.modelId = modelId;
        return wrapStream(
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
