import { createHmac } from "node:crypto";
import type { LanguageModel, LanguageModelMiddleware } from "ai";
import type { ModelUsageContext } from "./modelProviderTypes";

export function createPromptCachingMiddleware(model: LanguageModel, context: ModelUsageContext, enabled: () => Promise<boolean>): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    transformParams: async ({ params }) => {
      if (typeof model !== "string" && model.provider === "anthropic.messages" && context.feature === "chat" && await enabled()) {
        const lastSystemIndex = params.prompt.findLastIndex((message) => message.role === "system");
        return {
          ...params,
          prompt: params.prompt.map((message, index) => index === lastSystemIndex
            ? {
              ...message,
              providerOptions: {
                ...message.providerOptions,
                anthropic: { ...message.providerOptions?.anthropic, cacheControl: { type: "ephemeral" } },
              },
            }
            : message),
        };
      }
      if (typeof model === "string" || model.provider !== "gateway" ||
        (!model.modelId.startsWith("anthropic/") && !model.modelId.startsWith("openai/")) ||
        !await enabled()) return params;
      if (model.modelId.startsWith("anthropic/")) {
        return {
          ...params,
          prompt: params.prompt.map((message) => {
            if (message.role !== "system" || !message.providerOptions?.anthropic?.cacheControl) return message;
            const { cacheControl: _cacheControl, ...anthropic } = message.providerOptions.anthropic;
            return { ...message, providerOptions: { ...message.providerOptions, anthropic } };
          }),
          providerOptions: {
            ...params.providerOptions,
            gateway: { ...params.providerOptions?.gateway, caching: "auto" },
          },
        };
      }
      const secret = process.env.BETTER_AUTH_SECRET;
      if (!context.trustedChatSessionId || !secret) return params;
      const namespace = context.teamId ? `team:${context.teamId}` : `user:${context.initiatingUserId}`;
      const promptCacheKey = createHmac("sha256", secret)
        .update(`htpr-7689:v1:${namespace}:${context.trustedChatSessionId}`)
        .digest("base64url").slice(0, 32);
      return {
        ...params,
        providerOptions: {
          ...params.providerOptions,
          openai: { ...params.providerOptions?.openai, promptCacheKey },
        },
      };
    },
  };
}
