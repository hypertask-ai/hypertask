import type { ToolSet } from "ai";
import {
  createAnthropicWebSearchTool,
  createOpenAiWebSearchTool,
  isPlatformAnthropicCredential,
} from "@/app/api/ai/_lib/aiFunding";
import {
  aiUsageProviderForCredential,
  isCustomEndpointConfig,
  isVercelAiGatewayKey,
  providerOptionsForAiModel,
  resolveAiModel,
  type AiGatewayFeature,
  type AiGatewayTags,
  type AiModelCredential,
} from "@/app/api/ai/_lib/modelProvider";
import { defaultAiModelOption, resolveHaikuModelId, type TAiModelOption } from "@/lib/aiModelOptions";
import type { ProviderId, SelectedModel } from "./editorAiPrompts";

const DEFAULT_PROVIDER: ProviderId = "openai";
const DEFAULT_MODEL = "gpt-6-luna";
const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5.6";
const CLAUDE_MODELS = new Set([
  "claude-sonnet-5.6",
  "claude-sonnet-5-6",
  "claude-sonnet-5.5",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-opus-5.6",
  "claude-opus-5-6",
  "claude-opus-5.5",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-haiku-5.5",
  "claude-haiku-5-5",
]);
const OPENAI_MODELS = new Set([
  "gpt-6-luna",
  "gpt-5.6-luna",
  "gpt-6.1-terra",
  "gpt-5.6-terra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-5.6-sol",
]);

const CLAUDE_TEMPERATURE_UNSUPPORTED_PREFIXES = [
  "claude-opus",
  "claude-sonnet-5",
  "claude-haiku-5",
] as const;

export function normalizeProvider(sourceSelected?: string | null): ProviderId {
  const source = (sourceSelected ?? "").trim().toLowerCase();
  if (
    source === "claude" ||
    source === "openai" ||
    source === "openrouter" ||
    source === "gateway" ||
    source === "custom"
  ) {
    return source;
  }
  return DEFAULT_PROVIDER;
}

function claudeAcceptsTemperature(model: string | null | undefined) {
  const normalized = String(model || "").toLowerCase();
  return !CLAUDE_TEMPERATURE_UNSUPPORTED_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix)
  );
}

export function normalizeGatewayTeamId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export function gatewayTagsForLookup(args?: {
  teamId?: unknown;
  projectId?: number | null;
  userId?: number | null;
}): AiGatewayTags | undefined {
  const teamId = normalizeGatewayTeamId(args?.teamId);
  const projectId = args?.projectId ?? null;
  const userId = args?.userId ?? null;
  if (!teamId && projectId == null && userId == null) return undefined;
  return { teamId, projectId, userId };
}

export function selectEditorModel(
  provider: ProviderId,
  modelId: string | null | undefined,
  byokCredential?: AiModelCredential,
  options?: {
    includeNativeWebSearch?: boolean;
    feature?: AiGatewayFeature;
    tags?: AiGatewayTags;
    modelOption?: TAiModelOption;
  }
): SelectedModel {
  const trimmedModel = modelId?.trim();
  const requestedModel = trimmedModel ? resolveHaikuModelId(trimmedModel) : undefined;
  const feature = options?.feature ?? "task-writer";
  const usageProvider = aiUsageProviderForCredential(
    provider,
    byokCredential,
    options?.modelOption
  );

  switch (provider) {
    case "claude": {
      const model =
        requestedModel && CLAUDE_MODELS.has(requestedModel)
          ? requestedModel
          : DEFAULT_CLAUDE_MODEL;
      const directModel = isPlatformAnthropicCredential(byokCredential) ||
        (typeof byokCredential === "string" && !isVercelAiGatewayKey(byokCredential))
        ? options?.modelOption?.directModel ?? model
        : model;
      const aiModel = resolveAiModel(provider, directModel, byokCredential, options?.modelOption);
      const directApiKey = isPlatformAnthropicCredential(byokCredential)
        ? byokCredential.apiKey
        : isVercelAiGatewayKey(byokCredential)
          ? undefined
          : typeof byokCredential === "string"
            ? byokCredential
            : undefined;
      return {
        provider,
        usageProvider,
        modelId: model,
        model: aiModel,
        providerOptions: providerOptionsForAiModel(
          aiModel,
          feature,
          options?.tags,
          options?.modelOption
        ),
        settings: {
          ...(claudeAcceptsTemperature(model) ? { temperature: 0.2 } : {}),
          maxOutputTokens: 16000,
        },
        tools: options?.includeNativeWebSearch
          ? ({
              web_search: createAnthropicWebSearchTool(directApiKey),
            } as ToolSet)
          : undefined,
      };
    }
    case "openrouter": {
      if (!requestedModel) {
        return selectEditorModel(
          DEFAULT_PROVIDER,
          DEFAULT_MODEL,
          undefined,
          options
        );
      }
      const aiModel = resolveAiModel(provider, requestedModel, byokCredential);
      return {
        provider,
        usageProvider,
        modelId: requestedModel,
        model: aiModel,
        providerOptions: providerOptionsForAiModel(
          aiModel,
          feature,
          options?.tags
        ),
        settings: { temperature: 0.2, maxOutputTokens: 16000 },
      };
    }
    case "gateway": {
      const model = requestedModel || defaultAiModelOption.model;
      const aiModel = resolveAiModel(
        provider,
        model,
        byokCredential,
        options?.modelOption
      );
      return {
        provider,
        usageProvider,
        modelId: model,
        model: aiModel,
        providerOptions: providerOptionsForAiModel(
          aiModel,
          feature,
          options?.tags,
          options?.modelOption
        ),
        settings: { temperature: 0.2, maxOutputTokens: 16000 },
      };
    }
    case "custom": {
      if (!isCustomEndpointConfig(byokCredential)) {
        throw new Error("A complete custom endpoint is required");
      }
      const aiModel = resolveAiModel(provider, "custom", byokCredential);
      return {
        provider,
        usageProvider,
        modelId: byokCredential.modelId,
        model: aiModel,
        providerOptions: undefined,
        settings: { temperature: 0.2, maxOutputTokens: 16000 },
      };
    }
    case "openai":
    default: {
      const model =
        requestedModel && OPENAI_MODELS.has(requestedModel)
          ? requestedModel
          : DEFAULT_MODEL;
      const aiModel = resolveAiModel("openai", model, byokCredential);
      const directApiKey = isVercelAiGatewayKey(byokCredential)
        ? undefined
        : typeof byokCredential === "string"
          ? byokCredential
          : undefined;
      return {
        provider: "openai",
        usageProvider,
        modelId: model,
        model: aiModel,
        providerOptions: providerOptionsForAiModel(
          aiModel,
          feature,
          options?.tags,
          options?.modelOption
        ),
        settings: {
          temperature: /^gpt-([5-9]|\d{2,})/.test(model.toLowerCase()) ? 1 : 0.2,
          maxOutputTokens: 16000,
        },
        tools: options?.includeNativeWebSearch
          ? ({ web_search: createOpenAiWebSearchTool(directApiKey) } as ToolSet)
          : undefined,
      };
    }
  }
}
