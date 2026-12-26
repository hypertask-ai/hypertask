import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { PLATFORM_ANTHROPIC_USAGE_PROVIDER } from "@/app/api/ai/_lib/aiFunding";
import { isHaiku45Model } from "@/lib/aiModelOptions";
import type { AiModelRoute } from "@/app/api/ai/_lib/teamProviderGuard";
import { createPromptCachingMiddleware } from "./modelProviderPromptCache";
import { allowanceFundedModels, platformAnthropicFundedModels, runtimeProviderOverrides } from "./modelProviderState";
import {
  aiPromptCachingEnabled,
  configureAiModelUsage,
  createUsageTracingMiddleware,
  modelUsageContexts,
} from "./modelProviderUsage";
import type { ModelUsageContext } from "./modelProviderTypes";

function teamProviderGuard(context: ModelUsageContext, route: AiModelRoute): LanguageModelMiddleware {
  try {
    return (require("@/app/api/ai/_lib/teamProviderGuard") as typeof import("@/app/api/ai/_lib/teamProviderGuard")).createTeamProviderGuardMiddleware(context, route);
  } catch (error) {
    if (process.env.NODE_ENV === "production") throw error;
    return { specificationVersion: "v4" };
  }
}

export function traceLanguageModel(
  model: LanguageModel,
  provider: string,
  route: AiModelRoute,
  replacement?: () => LanguageModel,
): LanguageModel {
  if (typeof model === "string") throw new Error("A resolved AI model is required");
  const context: ModelUsageContext = { provider };
  let traced = wrapLanguageModel({
    model,
    middleware: [
      teamProviderGuard(context, route),
      createUsageTracingMiddleware(
        context,
        model.modelId,
        allowanceFundedModels.get(model),
        runtimeProviderOverrides.get(model),
      ),
      createPromptCachingMiddleware(model, context, () => aiPromptCachingEnabled(traced)),
    ],
  });
  if (replacement && isHaiku45Model(model.modelId)) {
    const upgradedModel = async () => {
      const enabled = await import("@/app/api/ai/_lib/planGate")
        .then(({ haiku55ModelEnabled }) => haiku55ModelEnabled(context.userId))
        .catch((error: unknown) => {
          console.warn("[ai] Could not check the Haiku upgrade; keeping the current model", error instanceof Error ? error.message : "unknown error");
          return false;
        });
      if (!enabled) return null;
      const upgraded = replacement();
      configureAiModelUsage(upgraded, context);
      return upgraded as ReturnType<typeof wrapLanguageModel>;
    };
    traced = wrapLanguageModel({
      model: traced,
      middleware: {
        specificationVersion: "v4",
        wrapGenerate: async ({ doGenerate, params }) => {
          const upgraded = await upgradedModel();
          return upgraded ? upgraded.doGenerate(params) : doGenerate();
        },
        wrapStream: async ({ doStream, params }) => {
          const upgraded = await upgradedModel();
          return upgraded ? upgraded.doStream(params) : doStream();
        },
      },
    });
  }
  if (provider === PLATFORM_ANTHROPIC_USAGE_PROVIDER) {
    platformAnthropicFundedModels.add(traced);
  }
  modelUsageContexts.set(traced, context);
  return traced;
}
