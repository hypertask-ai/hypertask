import { randomUUID } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import type { LanguageModel, LanguageModelMiddleware } from "ai";
import {
  PLATFORM_ANTHROPIC_USAGE_PROVIDER,
  providerErrorDetails,
  recordAnthropicMonthlySpend,
  withProviderErrorDetails,
} from "@/app/api/ai/_lib/aiFunding";
import {
  modelCostUsd,
  modelPricing,
  recordDirectAnthropicTeamSpend,
  sharedAiAllowanceErrorMessage,
  teamAllowanceSnapshot,
} from "@/app/api/ai/_lib/sharedAllowance";
import { isHaiku55Model } from "@/lib/aiModelOptions";
import { identifyPrompt } from "@/lib/ai/prompts/registry";
import { recordAiChatTurn, type AiChatTurnRecord } from "@/lib/telemetry/aiChatObservability";
import { reportError } from "@/lib/errors/reportError";
import { logAiUsage, type AiUsageRecord } from "./aiUsage";
import type { ModelUsageContext, RuntimeProvider } from "./modelProviderTypes";

export const modelUsageContexts = new WeakMap<object, ModelUsageContext>();

function reasoningApi(): typeof import("@/app/api/ai/_lib/reasoningEffort") | null {
  try {
    const loaded = require("@/app/api/ai/_lib/reasoningEffort") as Partial<typeof import("@/app/api/ai/_lib/reasoningEffort")> | null;
    if (!loaded || typeof loaded.applyReasoningToParams !== "function") return null;
    return loaded as typeof import("@/app/api/ai/_lib/reasoningEffort");
  } catch (error) {
    console.warn("[ai/model-usage] reasoning settings unavailable", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

export function configureAiModelUsage(model: LanguageModel, context: ModelUsageContext): void {
  if (typeof model === "string") return;
  const current = modelUsageContexts.get(model);
  if (current) Object.assign(current, Object.fromEntries(Object.entries(context).filter(([, value]) => value != null)));
}

export function inheritAiModelUsage(model: LanguageModel, source: LanguageModel): void {
  if (typeof model === "string" || typeof source === "string") return;
  const context = modelUsageContexts.get(source);
  if (!context) return;
  const current = modelUsageContexts.get(model);
  if (current) Object.assign(current, context);
  else modelUsageContexts.set(model, context);
}

export async function aiPromptCachingEnabled(model: LanguageModel): Promise<boolean> {
  if (typeof model === "string") return false;
  const context = modelUsageContexts.get(model);
  if (!context?.initiatingUserId) return false;
  if (model.provider === "anthropic.messages" && context.feature === "chat") return true;
  if (model.provider !== "gateway") return false;
  return context.promptCachingEnabled ??= Promise.resolve(true);
}

export async function recordReplacedDirectUsage(modelId: string, usage: { inputTokens?: { total?: number; cacheRead?: number; cacheWrite?: number }; outputTokens?: { total?: number } } | undefined, context?: ModelUsageContext, provider: string = PLATFORM_ANTHROPIC_USAGE_PROVIDER) {
  const inputTokens = usage?.inputTokens?.total ?? 0;
  const outputTokens = usage?.outputTokens?.total ?? 0;
  if (!inputTokens && !outputTokens) return;
  const cachedInputTokens = usage?.inputTokens?.cacheRead ?? 0;
  const cacheWriteInputTokens = usage?.inputTokens?.cacheWrite ?? 0;
  const costUsd = await generationCostUsd(
    modelId, provider,
    inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens,
  );
  await Promise.allSettled([
    ...(provider === PLATFORM_ANTHROPIC_USAGE_PROVIDER ? [recordAnthropicMonthlySpend(costUsd)] : []),
    ...(typeof recordDirectAnthropicTeamSpend === "function"
      ? [recordDirectAnthropicTeamSpend({ teamId: context?.teamId, feature: context?.feature, costUsd })]
      : []),
    logAiUsage({
      userId: context?.userId ?? null,
      teamId: context?.teamId,
      projectId: context?.projectId,
      taskId: context?.taskId,
      agentId: context?.agentId,
      feature: context?.feature ?? "unattributed",
      promptId: context?.promptId,
      promptVersion: context?.promptVersion,
      provider,
      model: modelId,
      outcome: "failed",
      traceId: randomUUID(),
      inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd,
    }),
  ]);
}

const FALLBACK_ANTHROPIC_RATES: Record<string, { inputUsdPerToken: number; outputUsdPerToken: number }> = {
  "claude-haiku": { inputUsdPerToken: 0.10 / 1_000_000, outputUsdPerToken: 0.50 / 1_000_000 },
  "claude-sonnet": { inputUsdPerToken: 3 / 1_000_000, outputUsdPerToken: 15 / 1_000_000 },
  "claude-opus": { inputUsdPerToken: 15 / 1_000_000, outputUsdPerToken: 75 / 1_000_000 },
};

function fallbackAnthropicPricing(modelId: string) {
  const normalized = modelId.toLowerCase();
  for (const [prefix, rates] of Object.entries(FALLBACK_ANTHROPIC_RATES)) {
    if (normalized.includes(prefix)) return rates;
  }
  return null;
}

async function generationCostUsd(modelId: string, provider: string, inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0) {
  if (!inputTokens && !outputTokens) return 0;
  if (provider === "byok:custom" || provider === "byok:baseten") return null;
  const slug = modelId.includes("/") ? modelId : `${modelId.startsWith("claude-") ? "anthropic" : "openai"}/${modelId}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pricing = await Promise.race([
      modelPricing(slug),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500); }),
    ]);
    if (pricing) {
      return modelCostUsd(pricing, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens);
    }
  } catch (error) {
    console.warn("[ai/model-usage] Could not load model pricing", error instanceof Error ? error.name : "unknown");
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (provider === PLATFORM_ANTHROPIC_USAGE_PROVIDER) {
    const fallback = fallbackAnthropicPricing(modelId);
    if (fallback) {
      return modelCostUsd(fallback, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens);
    }
  }
  return null;
}

export function createUsageTracingMiddleware(
  context: ModelUsageContext,
  modelId: string,
  allowanceUsd?: number,
  runtimeProvider?: RuntimeProvider,
): LanguageModelMiddleware {
  if (runtimeProvider) runtimeProvider.usageContext = context;
  const start = (prompt: unknown) => {
    const startedAt = performance.now();
    const attribution = { ...context };
    const identity = identifyPrompt(prompt);
    const traceId = randomUUID();
    let recorded = false;
    return (outcome: "ok" | "failed" | "cancelled", usage?: { inputTokens: { total?: number; cacheRead?: number; cacheWrite?: number }; outputTokens: { total?: number } }, error?: unknown) => {
      if (recorded) return;
      recorded = true;
      const inputTokens = usage?.inputTokens.total ?? 0;
      const outputTokens = usage?.outputTokens.total ?? 0;
      const cachedInputTokens = usage?.inputTokens.cacheRead ?? null;
      const cacheWriteInputTokens = usage?.inputTokens.cacheWrite ?? null;
      const effectiveProvider = runtimeProvider?.provider ?? attribution.provider ?? "unknown";
      const row: AiUsageRecord = {
        userId: attribution.userId ?? null,
        teamId: attribution.teamId,
        projectId: attribution.projectId,
        taskId: attribution.taskId,
        agentId: attribution.agentId,
        feature: attribution.feature ?? "unattributed",
        provider: effectiveProvider,
        model: runtimeProvider?.modelId ?? modelId,
        promptId: attribution.promptId ?? identity.promptId,
        promptVersion: attribution.promptVersion ?? identity.promptVersion,
        traceId,
        outcome,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        cacheWriteInputTokens,
        totalTokens: inputTokens + outputTokens,
        latencyMs: Math.min(2147483647, Math.max(0, Math.round(performance.now() - startedAt))),
      };
      const details = outcome === "failed" && error ? providerErrorDetails(error) : null;
      const errorClass = details?.errorClass ?? "none";
      const observation = (async () => {
        row.costUsd = await generationCostUsd(row.model, row.provider, inputTokens, outputTokens, cachedInputTokens ?? undefined, cacheWriteInputTokens ?? undefined);
        let allowanceSnapshot: Awaited<ReturnType<typeof teamAllowanceSnapshot>> = null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (row.teamId && allowanceUsd !== undefined) {
            allowanceSnapshot = await Promise.race([
              teamAllowanceSnapshot(row.teamId, allowanceUsd),
              new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500); }),
            ]);
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
        const authError = outcome === "failed" && attribution.feature === "chat" && row.provider === "byok:deepseek" && typeof attribution.userId === "number" ? await import("@/lib/ai/chatStream/errors").then(({ normalizeProviderAuthError }) => normalizeProviderAuthError(error, attribution.userId!)).catch((authCheckError: unknown) => {
          console.warn("[ai/model-usage] provider auth error check failed", { errorName: authCheckError instanceof Error ? authCheckError.name : "unknown" });
          return error;
        }) : error;
        const ownKeyNoCredit = errorClass === "credit_exhausted" && typeof attribution.userId === "number" ? await import("@/lib/ai/ownKeyNoCredit").then(({ ownKeyNoCreditRefusal }) => ownKeyNoCreditRefusal(row.provider, error, attribution.userId!)).catch((refusalError: unknown) => {
          console.warn("[ai/model-usage] Could not check the own key credit refusal", refusalError instanceof Error ? refusalError.name : "unknown");
          return null;
        }) : null;
        await Promise.allSettled([
          logAiUsage(row),
          ...(row.provider === PLATFORM_ANTHROPIC_USAGE_PROVIDER
            ? [recordAnthropicMonthlySpend(row.costUsd)]
            : []),
          recordAiChatTurn({
            ...row as typeof row & Pick<AiChatTurnRecord, "userId" | "projectId" | "taskId" | "agentId">, traceId, latencyMs: row.latencyMs!, outcome,
            teamId: row.teamId as AiChatTurnRecord["teamId"],
            teamAllowanceUsd: allowanceSnapshot?.allowanceUsd ?? null,
            teamAllowanceUsedUsd: allowanceSnapshot?.usedUsd ?? null,
            providerError: details,
            error: outcome !== "failed" ? undefined : details ? withProviderErrorDetails("AI model generation failed", details) : "AI model generation failed",
          }),
          ...(outcome === "failed" && !sharedAiAllowanceErrorMessage(error) && !(authError instanceof Error && authError.name === "AiProviderAuthenticationError") && !ownKeyNoCredit ? [reportError({
            message: "AI model generation failed",
            source: "server",
            fingerprintKey: `ai-generation:${errorClass}`,
            extra: { route: "modelProvider", stage: "inference", errorClass, ...details },
          })] : []),
        ]);
      })().catch((observationError: unknown) => {
        console.warn("[ai/model-usage] Could not record the model usage", observationError instanceof Error ? observationError.name : "unknown");
      });
      try {
        waitUntil(observation);
      } catch (waitError) {
        console.warn("[ai/model-usage] Could not extend the request for usage recording", waitError instanceof Error ? waitError.name : "unknown");
      }
    };
  };
  return {
    specificationVersion: "v4",
    transformParams: async ({ params }) => {
      const reasoning = reasoningApi();
      const optIn = reasoning !== null &&
        (context.userReasoning === true || (Number.isInteger(context.userId) && Number(context.userId) > 0));
      if (!isHaiku55Model(modelId)) {
        return optIn && reasoning ? reasoning.applyReasoningToParams(params, context, modelId) : params;
      }
      const enabled = await import("@/app/api/ai/_lib/planGate")
        .then(({ haiku55ModelEnabled }) => haiku55ModelEnabled(context.userId))
        .catch((error: unknown) => {
          console.warn("[ai/model-usage] Haiku availability check failed", { errorName: error instanceof Error ? error.name : "unknown" });
          return false;
        });
      if (!enabled) throw new Error("This AI model is unavailable.");
      const { temperature: _temperature, topP: _topP, topK: _topK, ...supportedParams } = params;
      if (optIn && reasoning) return reasoning.applyReasoningToParams(supportedParams, context, modelId);
      const directOutput = params.responseFormat?.type === "json" ||
        (params.maxOutputTokens != null && params.maxOutputTokens <= 1200);
      return {
        ...supportedParams,
        providerOptions: {
          ...params.providerOptions,
          anthropic: {
            ...params.providerOptions?.anthropic,
            thinking: { type: directOutput ? "disabled" : "adaptive" },
            effort: directOutput ? "low" : "medium",
          },
          ...(directOutput && (context.provider === "byok:openrouter" || context.provider === "openrouter") ? {
            openrouter: {
              ...params.providerOptions?.openrouter,
              reasoning: { enabled: false },
            },
          } : {}),
        },
      };
    },
    wrapGenerate: async ({ doGenerate, params }) => {
      const record = start(params.prompt);
      try {
        const result = await doGenerate();
        record(result.finishReason.unified === "error" ? "failed" : "ok", result.usage);
        return result;
      } catch (error) {
        record(params.abortSignal?.aborted ? "cancelled" : "failed", undefined, error);
        throw error;
      }
    },
    wrapStream: async ({ doStream, params }) => {
      const record = start(params.prompt);
      try {
        const result = await doStream();
        const reader = result.stream.getReader();
        let failed = false;
        let streamError: unknown;
        return {
          ...result,
          stream: new ReadableStream({
            async pull(controller) {
              try {
                const item = await reader.read();
                if (item.done) {
                  record(params.abortSignal?.aborted ? "cancelled" : "failed", undefined, streamError);
                  controller.close();
                  return;
                }
                const chunk = item.value;
                if (chunk.type === "finish") record(failed || chunk.finishReason.unified === "error" ? "failed" : "ok", chunk.usage, streamError);
                if (chunk.type === "error") {
                  failed = true;
                  streamError = chunk.error;
                }
                controller.enqueue(chunk);
              } catch (error) {
                record(params.abortSignal?.aborted ? "cancelled" : "failed", undefined, error);
                controller.error(error);
              }
            },
            async cancel(reason) {
              record(failed ? "failed" : "cancelled", undefined, streamError);
              await reader.cancel(reason);
            },
          }),
        };
      } catch (error) {
        record(params.abortSignal?.aborted ? "cancelled" : "failed", undefined, error);
        throw error;
      }
    },
  };
}
