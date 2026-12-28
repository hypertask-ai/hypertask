import { userIdSchema, type AgentId, type ProjectId, type TaskId, type UserId } from "@/lib/ids";
import type { Agent, Project, Task, User } from "@prisma/client";
import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { resolveAiModel as resolveLegacyAiModel, aiUsageProviderForCredential, configureAiModelUsage, type AiGatewayTags, isAiGatewayEnabled, providerOptionsForAiModel } from "@/app/api/ai/_lib/modelProvider";
import { defaultModelKeyFor } from "@/lib/aiModelOptions";
import { resolveAiFallbackCredential, getAiDefaultModelContext, resolveAutomaticAiModel, getByokOrTeamGatewayApiKeyForProvider } from "@/app/api/ai/_lib/byokKeys";
import { renderPrompt } from "@/lib/ai/prompts/registry";
import { generateText } from "ai";

function titleReasoningApi(): Pick<typeof import("@/app/api/ai/_lib/reasoningEffort"), "applyReasoningToParams" | "CHAT_TITLE_MAX_OUTPUT_TOKENS"> | null {
  try {
    const loaded = require("@/app/api/ai/_lib/reasoningEffort") as Partial<typeof import("@/app/api/ai/_lib/reasoningEffort")> | null;
    if (!loaded || typeof loaded.applyReasoningToParams !== "function" || typeof loaded.CHAT_TITLE_MAX_OUTPUT_TOKENS !== "number") return null;
    return loaded as Pick<typeof import("@/app/api/ai/_lib/reasoningEffort"), "applyReasoningToParams" | "CHAT_TITLE_MAX_OUTPUT_TOKENS">;
  } catch {
    return null;
  }
}

export function fallbackTitle(message: string) {
  return message
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 8)
    .join(" ")
    .replace(/^["']|["']$/g, "")
    .replace(/[.!?;:,]+$/g, "")
    .trim();
}

export async function generateConversationTitle(
  content: string,
  message: string,
  byokApiKey?: string,
  tags?: AiGatewayTags,
  usageContext?: {
    userId: UserId;
    projectId?: ProjectId | null;
    taskId?: TaskId | null;
    agentId?: AgentId | null;
  },
  abortSignal?: AbortSignal,
) {
  const fallback = fallbackTitle(message);
  if (!byokApiKey && !isAiGatewayEnabled()) {
    return fallback;
  }
  try {
    const rawUserId = usageContext?.userId ?? tags?.userId;
    const userId = rawUserId == null ? rawUserId : userIdSchema.parse(rawUserId);
    const defaultContext = { ...(typeof getAiDefaultModelContext === "function" ? await getAiDefaultModelContext({ trustedTeamId: tags?.teamId, projectId: usageContext?.projectId as ProjectId | null | undefined ?? tags?.projectId as ProjectId | null | undefined, userId }) : { haiku55Enabled: false, byok: undefined }), openaiOnlyDefaultEnabled: false };
    if ("anthropicDisabled" in defaultContext && defaultContext.anthropicDisabled) return fallback;
    const useHaiku = defaultModelKeyFor(defaultContext, "gpt-6-luna") === "claude-haiku-5-5";
    const provider = useHaiku ? defaultContext.byok?.provider === "openrouter" ? "openrouter" : "claude" : "openai";
    const modelInput = await resolveAiFallbackCredential(async () => useHaiku
      ? defaultContext.byok?.credential ?? await getByokOrTeamGatewayApiKeyForProvider(provider, undefined, {
          trustedTeamId: tags?.teamId,
          projectId: usageContext?.projectId as ProjectId | null | undefined ?? tags?.projectId as ProjectId | null | undefined,
          userId,
        })
      : byokApiKey, new Error("This team needs its own AI key for titles."));
    const model = defaultContext.haiku55Enabled ? resolveAutomaticAiModel(provider, useHaiku ? provider === "openrouter" ? "anthropic/claude-haiku-5.5" : "claude-haiku-5-5" : "gpt-6-luna", modelInput, { haiku55Enabled: defaultContext.haiku55Enabled, lookup: { trustedTeamId: tags?.teamId, projectId: usageContext?.projectId as ProjectId | null | undefined ?? tags?.projectId as ProjectId | null | undefined, userId }, feature: "chat" }) : resolveLegacyAiModel("openai", "gpt-6-luna", byokApiKey);
    const usageProvider = useHaiku ? aiUsageProviderForCredential(provider, modelInput) : provider;
    const modelId = typeof model === "string" ? model : (model.modelId ?? "gpt-6-luna");
    const titleReasoning = titleReasoningApi();
    const titleOutputCap = titleReasoning?.CHAT_TITLE_MAX_OUTPUT_TOKENS ?? 64;
    let providerOptions = providerOptionsForAiModel(model, "chat", tags);
    if (titleReasoning) {
      providerOptions = titleReasoning.applyReasoningToParams(
        { providerOptions },
        { reasoningFeature: "chat-title", provider: usageProvider },
        modelId,
      ).providerOptions ?? providerOptions;
    }
    configureAiModelUsage(model, {
      ...usageContext,
      userId,
      teamId: tags?.teamId ?? null,
      provider: usageProvider,
      feature: "chat",
      reasoningFeature: "chat-title",
    });
    const result = await generateText({
      experimental_download: downloadWithoutBrotli,
      model,
      instructions:
        renderPrompt("title-instructions-1"),
      messages: [{ role: "user", content: content || message }],
      temperature: 1,
      maxRetries: 1,
      abortSignal,
      maxOutputTokens: titleOutputCap,
      providerOptions,
    });

    const cleaned = fallbackTitle(result.text);
    return cleaned || fallback;
  } catch (error) {
    if (abortSignal?.aborted) throw error;
    console.error("[ai/chat/stream] title generation failed", error);
    return fallback;
  }
}
