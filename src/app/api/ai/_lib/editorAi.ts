import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
export { escapeHtml, extractHtmlBlocks, extractImgSrcs, filterOneImagePass, normalizeTiptapOutput, reattachHtmlBlocks, reinjectMissingImages, stripCodeFences, NVC_STYLE_RULE, HOUSE_OUTPUT_STYLE, TASK_AUTHORING_STYLE, TASK_AUTHORING_WEB_STYLE, createTaskAuthoringStyle, createPromptForTiptapForwardSlash, createKanbanSystemPrompt, createTaskAndModelContext, createUploadedDocumentsContext, createTaskWriterPromptParts, SSE_HEADERS, sseFrame, createSseErrorResponse, sleep, filePartFromTaskWriterFile, createTaskWriterUserContent, taskRowToContext, commentRowToContext, createDocumentAttachmentSummary } from "./editorAiPrompts";
export type { ProviderId, CookieUser, TaskWriterFile, SelectedModel } from "./editorAiPrompts";
import { taskRowToContext, commentRowToContext, type ProviderId, type CookieUser, type SelectedModel } from "./editorAiPrompts";
export { normalizeProvider, defaultModelSelection } from "./modelProviderEditorSelection";
import { DEFAULT_PROVIDER, defaultModelSelection, gatewayTagsForLookup, getPersonalModelOptionId, nativeSearchForSelection, normalizeGatewayTeamId, resolveTaskWriterSelection, selectionFromModelOption } from "./modelProviderEditorSelection";
import { cookies, headers } from "next/headers";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { wrapLanguageModel, type ToolSet } from "ai";
import {
  createAnthropicWebSearchTool,
  createOpenAiWebSearchTool,
  isCustomerPaidCredential,
  isPlatformAnthropicCredential,
} from "@/app/api/ai/_lib/aiFunding";
import { searchComments, searchTasks, type TurbopufferTaskRow } from "@/utils/controllers/turbopuffer/turbopufferHelper";
import { retrieveCustomInstructionFileContext } from "@/app/api/ai/_lib/customInstructions";
import {
  configureAiModelUsage,
  inheritAiModelUsage,
  aiUsageProviderForCredential,
  isCustomEndpointConfig,
  isVercelAiGatewayKey,
  providerOptionsForAiModel,
  resolveAiModel,
  type AiModelCredential,
  type AiGatewayTags,
  type AiGatewayFeature,
} from "@/app/api/ai/_lib/modelProvider";
import { tokenPassModelsForSettings } from "@/app/api/ai/_lib/tokenPassOrder";
import { resolveAutoFundingContext, resolveAiFallbackCredential, getAiDefaultModelContext, getByokOrTeamGatewayApiKeyForProvider, getByokOrTeamGatewayApiKeyForModelOption, getTeamGatewayApiKey, type ByokProviderFlag } from "@/app/api/ai/_lib/byokKeys";
import { sharedAiAllowanceErrorMessage } from "@/app/api/ai/_lib/sharedAllowance";
import { previousModelForFailedStream } from "@/app/api/ai/chat/stream/modelFallback";
import { filterModelOptionForTeam, getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { defaultAiModelOption, getDefaultAiModelOptionForPlan, getAiModelOptionById, isLunaBlockedForPlan, preferredAiModelOption, isGrokGemini4ModelKey, resolveHaikuModelId, type TAiModelOption } from "@/lib/aiModelOptions";
import { taskWriterPickerOption } from "@/lib/taskWriterPickerAuto";
import { resolveTeamProviderEnabled } from "@/lib/aiProviders";
import { autoForcedProvider, autoModelEnabled, isAutoRequest, pickAutoModelOption } from "@/app/api/ai/_lib/autoModel";
import { getAiFeatureModelOverride, type UserFacingModelFeature } from "@/lib/systemModelLadder";
import { assertModelAllowedForPlan, haiku55ModelEnabled, storePlanIdForProject } from "@/app/api/ai/_lib/planGate";
import { excludeLoadedTaskRows } from "@/app/api/ai/_lib/taskWriterPrompt";
import { mergeTaskWriterContextBudget } from "@/app/api/ai/_lib/taskWriterBoardResearch";
import prisma from "@/lib/prisma";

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
  "gpt-6.3-astra",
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

export async function getCurrentUserFromCookies(): Promise<CookieUser | null> {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    if (!userCookie?.value) {
      const { getSessionUser } = await import("@/lib/auth/getSessionUser");
      const session = await getSessionUser(await headers());
      if (session?.source !== "cli-bearer") return null;
      const user = await prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, email: true, displayName: true },
      });
      return user ? { id: user.id, email: user.email, displayName: user.displayName ?? undefined, source: "cli-bearer" } : null;
    }
    return JSON.parse(userCookie.value) as CookieUser;
  } catch (error) {
    console.log("getCurrentUserFromCookies error:", error);
    return null;
  }
}

export function errorMessage(error: unknown) {
  const allowanceMessage = sharedAiAllowanceErrorMessage(error);
  if (allowanceMessage) return allowanceMessage;
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Sorry, an error occurred while processing your request.";
}

function claudeAcceptsTemperature(model: string | null | undefined) {
  const normalized = String(model || "").toLowerCase();
  return !CLAUDE_TEMPERATURE_UNSUPPORTED_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix)
  );
}

export async function selectTiptapModel(args?: {
  teamId?: unknown;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  taskId?: TaskId | number | null;
  agentId?: AgentId | string | null;
  teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null;
  teamContext?: { teamId: TeamId | string | null; settings: unknown };
}): Promise<SelectedModel> {
  const selected = await selectTaskWriterModel({
    teamId: args?.teamId,
    projectId: args?.projectId,
    userId: args?.userId,
    feature: "editor",
    aiFeature: "improveWriting",
    agentId: args?.agentId ?? null,
    teamScope: args?.teamScope,
    teamContext: args?.teamContext,
  });

  configureAiModelUsage(selected.model, {
    userId: args?.userId,
    teamId: selected.teamId,
    projectId: args?.projectId,
    taskId: args?.taskId,
    agentId: args?.agentId,
    provider: selected.usageProvider,
    feature: "editor",
    reasoningFeature: "slash-rewrite",
  });
  return selected;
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

export async function selectTaskWriterModel(args: {
  sourceSelected?: string | null;
  modelSelected?: string | null;
  modelOptionId?: string | null;
  byokProviderFlags?: ByokProviderFlag[] | null;
  teamId?: unknown;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  feature?: AiGatewayFeature;
  aiFeature?: UserFacingModelFeature;
  teamContext?: { teamId: TeamId | string | null; settings: unknown };
  agentId?: AgentId | string | null;
  taskWriterAgentId?: AgentId | string | null;
  teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null;
}) {
  const taskWriterSonnet = args.aiFeature === "taskWriter" && Boolean(args.userId);
  const agentId = args.agentId ?? (args.teamScope != null || taskWriterSonnet ? args.taskWriterAgentId : null);
  const teamContext =
    args.teamContext ??
    (await getProjectTeamProviderContext(args.projectId, args.userId, args.agentId ?? args.taskWriterAgentId, args.teamScope));
  const keyLookup = teamContext.teamId
    ? {
        trustedTeamId: teamContext.teamId,
        teamScope: args.teamScope,
        userId: args.userId,
        agentId: agentId ?? null,
      }
    : {
        teamId: args.teamId,
        teamScope: args.teamScope,
        projectId: args.projectId,
        userId: args.userId,
        agentId: agentId ?? null,
      };
  const settledValue = <T>(r: PromiseSettledResult<T>): T => { if (r.status === "rejected") throw r.reason; return r.value; };
  const savedModelAutoEnabled = Boolean(args.aiFeature && typeof args.userId === "number");
  const [storePlanIdResult, haiku55EnabledResult, personalModelResult] = await Promise.allSettled([
    storePlanIdForProject(teamContext.teamId ? undefined : args.projectId, teamContext.teamId),
    haiku55ModelEnabled?.(args.userId) ?? Promise.resolve(false),
    args.aiFeature && (!taskWriterSonnet || savedModelAutoEnabled) ? getPersonalModelOptionId(args.userId, teamContext.teamId, args.aiFeature) : Promise.resolve(null),
  ]);
  const storePlanId = settledValue(storePlanIdResult);
  let hasEligibleByokCredential = false;
  if (storePlanId === "BYOK") {
    const credential = await getByokOrTeamGatewayApiKeyForModelOption(
      preferredAiModelOption,
      args.byokProviderFlags,
      keyLookup,
    );
    const sharedKey = process.env.AI_GATEWAY_API_KEY?.trim();
    hasEligibleByokCredential = isCustomerPaidCredential(credential, sharedKey);
  }
  const haiku55Enabled = settledValue(haiku55EnabledResult) ?? false;
  const defaultContext = haiku55Enabled
    ? await getAiDefaultModelContext(keyLookup, true, storePlanId, args.byokProviderFlags)
    : { hasByok: false, byok: undefined, haikuDefaultEnabled: false, backgroundClaudeEnabled: false, openaiOnlyDefaultEnabled: false };
  const requestDefaultModelOption = getDefaultAiModelOptionForPlan(
    storePlanId,
    haiku55Enabled ? defaultContext.hasByok : hasEligibleByokCredential,
    haiku55Enabled,
    defaultContext.haikuDefaultEnabled,
    defaultContext,
  );
  const rawPersonalModelOptionId = settledValue(personalModelResult);
  const personalAuto = typeof isAutoRequest === "function" && isAutoRequest(rawPersonalModelOptionId);
  const personalModelOptionId = personalAuto ? null : rawPersonalModelOptionId;
  const explicitAutoRequest =
    typeof isAutoRequest === "function" &&
    (isAutoRequest(args.modelOptionId) || isAutoRequest(args.modelSelected));
  const pickerSelection = args.aiFeature === "taskWriter" && typeof args.userId === "number"
    ? taskWriterPickerOption(args.modelOptionId, args.modelSelected, haiku55Enabled)
    : null;
  const namedPickerOption = pickerSelection && pickerSelection !== "auto" ? pickerSelection : null;
  const explicitOption = savedModelAutoEnabled && args.aiFeature && !namedPickerOption && !getAiFeatureModelOverride(args.aiFeature, teamContext.settings, haiku55Enabled)
    ? getAiModelOptionById(args.modelOptionId, haiku55Enabled)
    : undefined;
  const requestAuto = pickerSelection === "auto" || explicitAutoRequest || (personalAuto && !explicitOption);
  const autoResults = requestAuto || (args.aiFeature && args.userId && !namedPickerOption && !explicitOption && !personalModelOptionId && await autoModelEnabled(args.userId) && !getAiFeatureModelOverride(args.aiFeature, teamContext.settings, haiku55Enabled))
    ? await Promise.allSettled([resolveAutoFundingContext(keyLookup, storePlanId, args.byokProviderFlags), autoForcedProvider(keyLookup)])
    : null;
  const autoPick = autoResults
    ? pickAutoModelOption({
        feature: args.aiFeature,
        settings: teamContext.settings,
        plan: storePlanId,
        ...settledValue(autoResults[0]),
        planDefault: requestDefaultModelOption,
        forcedProvider: settledValue(autoResults[1]),
      })
    : null;
  let selection = namedPickerOption
    ? selectionFromModelOption(namedPickerOption)
    : autoPick
    ? selectionFromModelOption(autoPick)
    : explicitOption
    ? selectionFromModelOption(explicitOption)
    : taskWriterSonnet && !savedModelAutoEnabled
    ? selectionFromModelOption(getAiModelOptionById("claude-sonnet-5-6-thinking")!)
    : args.aiFeature
    ? defaultModelSelection(
        teamContext.settings,
        args.aiFeature,
        personalModelOptionId,
        true,
        requestDefaultModelOption,
        haiku55Enabled,
      )
    : resolveTaskWriterSelection(
        args.sourceSelected,
        args.modelSelected,
        args.modelOptionId,
        requestDefaultModelOption,
        haiku55Enabled,
      );
  if (selection.modelOption) {
    selection = selectionFromModelOption(
      filterModelOptionForTeam(selection.modelOption, teamContext.settings, haiku55Enabled)
    );
  }
  if (isGrokGemini4ModelKey(selection.modelOption?.modelKey)) {
    selection = selectionFromModelOption(
      filterModelOptionForTeam(requestDefaultModelOption, teamContext.settings, haiku55Enabled),
    );
  }
  if (
    isLunaBlockedForPlan(
      selection.modelOption,
      storePlanId,
      hasEligibleByokCredential,
    )
  ) {
    selection = selectionFromModelOption(
      filterModelOptionForTeam(requestDefaultModelOption, teamContext.settings, haiku55Enabled),
    );
  }
  const haikuByok = defaultContext.byok?.provider === "openrouter" &&
    !resolveTeamProviderEnabled(teamContext.settings, "openrouter")
    ? undefined : defaultContext.byok;
  const getSelectionApiKey = (
    selected: ReturnType<typeof resolveTaskWriterSelection>
  ) =>
    selected.modelOption?.modelKey === "claude-haiku-5-5" && haikuByok
      ? Promise.resolve(haikuByok.credential)
      : selected.modelOption
      ? getByokOrTeamGatewayApiKeyForModelOption(
          selected.modelOption,
          args.byokProviderFlags,
          keyLookup
        )
      : selected.provider === "gateway"
        ? getTeamGatewayApiKey(keyLookup)
        : getByokOrTeamGatewayApiKeyForProvider(
            selected.provider,
            args.byokProviderFlags,
            keyLookup
          );
  let byokApiKey = await getSelectionApiKey(selection);
  if (selection.provider === "custom" && !isCustomEndpointConfig(byokApiKey)) {
    selection = defaultModelSelection(
      teamContext.settings,
      args.aiFeature ?? "taskWriter",
      personalModelOptionId,
      false,
      requestDefaultModelOption,
      haiku55Enabled,
    );
    byokApiKey = await resolveAiFallbackCredential(
      () => getSelectionApiKey(selection), new Error("This team's custom AI key is unavailable."),
    );
  }
  if (selection.provider === "openrouter") {
    if (isVercelAiGatewayKey(byokApiKey)) {
      selection = defaultModelSelection(
        teamContext.settings,
        args.aiFeature ?? "taskWriter",
        personalModelOptionId,
        true,
        requestDefaultModelOption,
        haiku55Enabled,
      );
    } else if (!byokApiKey) {
      selection = defaultModelSelection(
        teamContext.settings,
        args.aiFeature ?? "taskWriter",
        personalModelOptionId,
        true,
        requestDefaultModelOption,
        haiku55Enabled,
      );
      byokApiKey = await resolveAiFallbackCredential(
        () => getSelectionApiKey(selection), new Error("This team's OpenRouter key is unavailable."),
      );
    }
  }
  if (isGrokGemini4ModelKey(selection.modelOption?.modelKey)) {
    selection = selectionFromModelOption(
      filterModelOptionForTeam(requestDefaultModelOption, teamContext.settings, haiku55Enabled),
    );
    byokApiKey = await getSelectionApiKey(selection);
  }
  if (selection.modelOption?.modelKey === "claude-haiku-5-5" && haikuByok?.provider === "openrouter") {
    selection = { ...selection, provider: "openrouter", model: "anthropic/claude-haiku-5.5" };
  }
  const sonnetSelection = taskWriterSonnet && !autoPick && selection.modelOption?.modelKey === "claude-sonnet-5-6";
  const pinnedSonnet = sonnetSelection && !namedPickerOption;
  if (pinnedSonnet && selection.modelOption) {
    selection.modelOption = {
      ...selection.modelOption,
      effort: "standard",
      providerOptions: {
        anthropic: { thinking: { type: "adaptive" }, effort: "medium" },
      },
    };
  }
  const [planCheckResult, nativeSearchResult] = await Promise.allSettled([
    !(sonnetSelection && (storePlanId === "Free" || storePlanId === "BYOK"))
      ? assertModelAllowedForPlan(args.projectId, selection.modelOption, teamContext.teamId, byokApiKey)
      : Promise.resolve(),
    nativeSearchForSelection(selection.provider, byokApiKey, teamContext.teamId ?? args.teamId),
  ]);
  settledValue(planCheckResult);
  const tags = gatewayTagsForLookup({
    teamId: teamContext.teamId ?? args.teamId,
    projectId: args.projectId,
    userId: args.userId,
  });
  const selectedModel = selectEditorModel(
    selection.provider,
    selection.model,
    byokApiKey,
    {
      feature: args.feature ?? "task-writer",
      tags,
      modelOption: selection.modelOption,
      includeNativeWebSearch: settledValue(nativeSearchResult),
    }
  );
  if (autoPick && args.userId) {
    configureAiModelUsage(selectedModel.model, { autoTokenPassModels: tokenPassModelsForSettings(teamContext.settings) });
  }
  const selected = {
    ...selectedModel,
    modelId: resolveHaikuModelId(selectedModel.modelId, haiku55Enabled),
    teamId: teamContext.teamId ?? normalizeGatewayTeamId(args.teamId),
  };
  const sameModelRetry = Boolean(defaultContext.backgroundClaudeEnabled);
  let hasOutput = false;
  let fellBack = false;
  const fallbackModel = async (error: unknown) => {
    if (fellBack) return null;
    const previous = previousModelForFailedStream(
      selected.modelId, error, hasOutput, false, haiku55Enabled, sameModelRetry,
    );
    if (previous && previous.model === selected.modelId) {
      fellBack = true;
      console.warn("[ai-model-fallback] retry on the same model", { model: selected.modelId, status: previous.status });
      return {
        model: selectedModel.model as LanguageModelV4,
        providerOptions: selected.providerOptions,
        crossProvider: false,
      };
    }
    if (!previous || (previous.model === "gpt-6-luna" && !resolveTeamProviderEnabled(teamContext.settings, "openai"))) return null;
    fellBack = true;
    console.warn(
      "[ai-model-fallback] falling back",
      { model: selected.modelId, fallback: previous.model, status: previous.status },
    );
    const fallbackCredential = await resolveAiFallbackCredential(async () =>
      previous.model === "gpt-6-luna" && !isVercelAiGatewayKey(byokApiKey)
        ? getByokOrTeamGatewayApiKeyForModelOption(
            getAiModelOptionById(previous.model)!, args.byokProviderFlags, keyLookup,
          )
        : byokApiKey, error);
    const fallback = selectEditorModel(
      previous.model === "gpt-6-luna" ? "openai" : selection.provider,
      previous.model,
      fallbackCredential,
      {
        feature: args.feature ?? "task-writer",
        tags,
        modelOption: previous.model === "gpt-6-luna"
          ? getAiModelOptionById(previous.model)
          : selection.modelOption ? { ...selection.modelOption, directModel: undefined } : undefined,
      },
    );
    inheritAiModelUsage(fallback.model, selected.model);
    if (previous.model === "gpt-6-luna") {
      configureAiModelUsage(fallback.model, { provider: fallback.usageProvider });
    }
    selected.modelId = fallback.modelId;
    selected.provider = fallback.provider;
    selected.usageProvider = fallback.usageProvider;
    selected.providerOptions = fallback.providerOptions;
    if (fallback.provider !== selection.provider) selected.tools = fallback.tools;
    return {
      model: fallback.model as LanguageModelV4,
      providerOptions: fallback.providerOptions,
      crossProvider: fallback.provider !== selection.provider,
    };
  };
  if (!previousModelForFailedStream(selected.modelId, { status: 404 }, false, false, haiku55Enabled, sameModelRetry)) {
    return selected;
  }
  selected.model = wrapLanguageModel({
    model: selectedModel.model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params }) => {
        try {
          const result = await doGenerate();
          hasOutput = true;
          return result;
        } catch (error) {
          const fallback = await fallbackModel(error);
          if (!fallback) throw error;
          const result = await fallback.model.doGenerate({
            ...params,
            ...(fallback.crossProvider ? { tools: params.tools?.filter((tool) => tool.type !== "provider") } : {}),
            providerOptions: fallback.providerOptions ?? {},
          });
          hasOutput = true;
          return result;
        }
      },
      wrapStream: async ({ doStream, params }) => {
        let result;
        try {
          result = await doStream();
        } catch (error) {
          const fallback = await fallbackModel(error);
          if (!fallback) throw error;
          result = await fallback.model.doStream({
            ...params,
            ...(fallback.crossProvider ? { tools: params.tools?.filter((tool) => tool.type !== "provider") } : {}),
            providerOptions: fallback.providerOptions ?? {},
          });
        }
        let reader = result.stream.getReader();
        let cancelled = false;
        let cancelReason: unknown;
        let finished = false;
        let preamble: Array<Extract<Awaited<ReturnType<typeof reader.read>>, { done: false }>["value"]> = [];
        let pending: typeof preamble = [];
        const switchReader = async (fallback: NonNullable<Awaited<ReturnType<typeof fallbackModel>>>) => {
          const next = (await fallback.model.doStream({
            ...params,
            ...(fallback.crossProvider ? { tools: params.tools?.filter((tool) => tool.type !== "provider") } : {}),
            providerOptions: fallback.providerOptions ?? {},
          })).stream.getReader();
          reader = next;
          if (cancelled) await next.cancel(cancelReason);
        };
        return {
          ...result,
          stream: new ReadableStream({
            async pull(controller) {
              try {
                while (true) {
                  if (pending.length) {
                    controller.enqueue(pending.shift()!);
                    return;
                  }
                  if (finished) {
                    controller.close();
                    return;
                  }
                  let item;
                  try {
                    item = await reader.read();
                  } catch (error) {
                    const fallback = await fallbackModel(error);
                    if (!fallback) throw error;
                    await switchReader(fallback);
                    preamble = [];
                    continue;
                  }
                  if (cancelled) return;
                  if (item.done) {
                    pending = preamble;
                    preamble = [];
                    finished = true;
                    continue;
                  }
                  if (item.value.type === "stream-start" || item.value.type === "response-metadata") {
                    preamble.push(item.value);
                    continue;
                  }
                  if (item.value.type === "error") {
                    const fallback = await fallbackModel(item.value.error);
                    if (fallback) {
                      await reader.cancel();
                      await switchReader(fallback);
                      preamble = [];
                      continue;
                    }
                  } else {
                    hasOutput = true;
                  }
                  pending = [...preamble, item.value];
                  preamble = [];
                }
              } catch (error) {
                if (!cancelled) controller.error(error);
              }
            },
            cancel(reason) {
              cancelled = true;
              cancelReason = reason;
              return reader.cancel(reason);
            },
          }),
        };
      },
    },
  });
  inheritAiModelUsage(selected.model, selectedModel.model);
  return selected;
}

export async function retrieveTaskWriterContext(args: {
  principal?: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal;
  projectId: ProjectId | number;
  projectIds?: number[];
  prompt: string;
  aiMode?: string | null;
  taskIds?: number[];
  reserveCommentBudget?: boolean;
  taskSearch?: Promise<TurbopufferTaskRow[]>;
}) {
  if (args.principal?.teamScope != null) {
    await (await import("./customInstructions")).assertProjectAccess(args.principal.userId as UserId, args.projectId as ProjectId, args.principal.agentId as AgentId | null | undefined, args.principal.teamScope);
  }
  const taskIds = (args.taskIds ?? []).filter((id) => Number.isInteger(id));
  const projectIds = args.projectIds?.length
    ? args.projectIds
    : [args.projectId];

  const [taskRowsRaw, commentRowsRaw, customInstructionFileContext] =
    await Promise.all([
      args.taskSearch ??
      searchTasks({
        searchQuery: args.prompt,
        projectIds,
        excludeStatuses: ["Deleted", "Archive"],
        topK: 50,
      }),
      searchComments({
        searchQuery: args.prompt,
        projectIds,
        excludeStatuses: ["Deleted", "Archive"],
        topK: 60,
        limit: 50,
      }),
      retrieveCustomInstructionFileContext({
        principal: args.principal,
        projectId: args.projectId as ProjectId,
        prompt: args.prompt,
      }),
    ]);

  const authorized = await (await import("@/lib/rag/authorizeIndexedRows")).authorizeIndexedRows(taskRowsRaw, commentRowsRaw, args.principal);
  const excluded = excludeLoadedTaskRows({
    taskRows: authorized.taskRows,
    commentRows: authorized.commentRows,
    loadedTaskIds: taskIds,
  });
  const { taskRows, commentRows } = args.reserveCommentBudget
    ? mergeTaskWriterContextBudget(excluded)
    : {
        taskRows: excluded.taskRows,
        commentRows: excluded.commentRows,
      };

  const rankedRows = args.reserveCommentBudget
    ? [...taskRows.map(taskRowToContext), ...commentRows.map(commentRowToContext)]
    : [...taskRows.map(taskRowToContext), ...commentRows.map(commentRowToContext)].slice(
        0,
        50
      );

  const projectContext = rankedRows.join("\n\n");

  return [projectContext, customInstructionFileContext]
    .filter(Boolean)
    .join("\n\n");
}
