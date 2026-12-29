import { ensureHtpr7038ModelReset } from "@/lib/ai/htpr7038ModelReset";
import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";

import { type LanguageModel } from "ai";
import { type AiProviderOptions, type AiModelCredential, type AiGatewayTags, configureAiModelUsage, isCustomEndpointConfig, isVercelAiGatewayKey } from "@/app/api/ai/_lib/modelProvider";
import { tokenPassModelsForSettings } from "@/app/api/ai/_lib/tokenPassOrder";
import { isCustomerPaidCredential } from "@/app/api/ai/_lib/aiFunding";
import { type TAiModelOption, type AiDefaultModelContext, preferredAiModelOption, getDefaultAiModelOptionForPlan, isLunaBlockedForPlan, getAiModelOptionById, getAiModelDefinition, isOpenAiOnlyPaidTeam, isGrokGemini4ModelKey } from "@/lib/aiModelOptions";
import type { StorePlanKind } from "@/lib/planFromStripePriceId";
import { resolveChatTeamContext, buildChatProviderContext } from "@/app/api/ai/_lib/chatTeamContext";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import { getAiProviderInfo, resolveTeamProviderEnabled } from "@/lib/aiProviders";
import { getAiModelPreferenceIds, type TAiModelPreferences, type TAiModelPreferenceSurface } from "@/lib/aiModelPreferences";
import { storePlanIdForProject, haiku55ModelEnabled, assertModelAllowedForPlan } from "@/app/api/ai/_lib/planGate";
import { resolveAutoFundingContext, resolveAiFallbackCredential, getAiDefaultModelContext, getByokOrTeamGatewayApiKeyForModelOption, getTeamGatewayApiKey, getByokOrTeamGatewayApiKeyForProvider } from "@/app/api/ai/_lib/byokKeys";
import { resolveAgentModelPin } from "@/lib/nativeAgent/modelPin";
import { filterModelOptionForTeam } from "@/app/api/ai/_lib/providerGate";
import { autoForcedProvider, autoModelEnabled, chatStepUp, isAutoRequest, pickAutoModelOption } from "@/app/api/ai/_lib/autoModel";

import { createSseErrorResponse, reportHandledChatError, errorMessage } from "@/lib/ai/chatStream/errors";
import { ChatRequest } from "@/lib/ai/chatStream/request";
import { AuthedUser, ProviderId } from "@/lib/ai/chatStream/types";

import { loadActingAgent } from "@/lib/ai/tools/helpers";
import { resolveModelSelection, selectionFromModelOption, ModelSelection, defaultModelSelection, selectModel } from "@/lib/ai/chatStream/models";
import type { AutoModelShadowTurn } from "@/lib/ai/jevAutoModelShadow";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";

const autoModelShadowAllowed = (userId: UserId) => import("@/app/api/ai/_lib/autoModelShadow").then(({ autoModelShadowEnabled }) => autoModelShadowEnabled(userId)).catch((error: unknown) => {
  console.warn("[ai/chat/stream] Could not check the auto model shadow flag", error instanceof Error ? error.name : "unknown");
  return false;
});

function startAutoModelShadow(turn: AutoModelShadowTurn) {
  import("@/lib/ai/jevAutoModelShadow")
    .then(({ shadowAutoModelTurnInBackground }) => shadowAutoModelTurnInBackground(turn))
    .catch((error: unknown) => {
      console.warn("[ai/chat/stream] Could not start the auto model shadow", error instanceof Error ? error.name : "unknown");
    });
}

function isBrowserLunaDefaultUnqualifiedHere(body: ChatRequest, serverContext: AiDefaultModelContext, plan: StorePlanKind | null | undefined) {
  if (body.modelFromDefault !== true) return false;
  if (getAiModelOptionById(body.modelOptionId ?? body.model, true)?.modelKey !== "gpt-6-luna") return false;
  return !isOpenAiOnlyPaidTeam({ ...serverContext, plan });
}

function isServerChosenDefaultTurn(body: ChatRequest, requested: { modelOptionId?: string | null; model?: string | null }) {
  return body.modelFromDefault === true && !requested.modelOptionId && !requested.model;
}

export async function loadTurnModel(body: ChatRequest, dbUser: AuthedUser) {
  function settledValue<T>(result: PromiseSettledResult<T>): T {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }

  let selected: {
    provider: ProviderId;
    usageProvider: string;
    modelId: string;
    resolvedModelId: string;
    model: LanguageModel;
    settings: { temperature?: number; maxOutputTokens?: number };
    providerOptions?: AiProviderOptions;
  };
  let titleByokApiKey: string | undefined;
  let streamCredential: AiModelCredential | undefined;
  let streamModelOption: TAiModelOption | undefined;
  const gatewayTags: AiGatewayTags = {
    teamId: null,
    projectId: null,
    userId: dbUser.id as UserId,
  };
  let usageProjectId: ProjectId | null = null;
  let actingAgent: Awaited<ReturnType<typeof loadActingAgent>> = null;
  let teamProviderSettings: unknown;
  let trustedChatSessionId: string | null = null;
  if (body.session_id) {
    const chatAgent = await prisma.chatSession.findFirst({
      relationLoadStrategy: "join",
      where: { id: body.session_id, userId: dbUser.id },
      select: { agent: { select: { runtimeType: true } } },
    });
    if (chatAgent) trustedChatSessionId = body.session_id;
    if (chatAgent?.agent?.runtimeType === "EXTERNAL") {
      return NextResponse.json(
        { error: "External agents are chatted with from Agent Chat" },
        { status: 400 }
      );
    }
  }
  try {
    const requestedProjectId = body.default_context?.project_id;
    const chatTeamContext = await resolveChatTeamContext({
      userId: dbUser.id,
      requestedProjectId,
      requestedTeamId: body.teamId ?? undefined,
      sessionId: body.session_id,
    });
    const providerContext = buildChatProviderContext(
      dbUser.id as UserId,
      chatTeamContext,
      requestedProjectId,
      body.teamId ?? undefined,
    );
    if (!providerContext) {
      return createSseErrorResponse(
        "The requested board or team is unavailable.",
        403,
      );
    }
    const planGateProjectId = providerContext.planGateProjectId;
    teamProviderSettings = chatTeamContext?.aiProviderSettings;
    usageProjectId = chatTeamContext?.projectId ?? null;
    gatewayTags.projectId = usageProjectId;
    gatewayTags.teamId = chatTeamContext?.teamId ?? null;
    let keyLookupContext = providerContext.keyLookupContext;
    if (!isAiFeatureEnabled(body.aiFeature, teamProviderSettings)) {
      return createSseErrorResponse(
        "This AI feature is turned off for your team",
        403,
      );
    }
    const [userSettingResult, storePlanIdResult, actingAgentResult, haiku55EnabledResult] = await Promise.allSettled([
      (async () => {
        await ensureHtpr7038ModelReset(dbUser.id);
        return prisma.userSetting.findUnique({
          where: { userId: dbUser.id },
          select: { aiModelPreferences: true },
        });
      })(),
      storePlanIdForProject(
        gatewayTags.teamId ? undefined : planGateProjectId,
        gatewayTags.teamId,
      ),
      loadActingAgent(body.session_id, dbUser.id as UserId),
      haiku55ModelEnabled?.(dbUser.id) ?? Promise.resolve(false),
    ]);
    const userSetting = settledValue(userSettingResult);
    const personalIds = getAiModelPreferenceIds(
      userSetting?.aiModelPreferences as
      | TAiModelPreferences
      | null
      | undefined,
      body.aiFeature as TAiModelPreferenceSurface,
      gatewayTags.teamId as TeamId | null | undefined,
    );
    const personalModelOptionId =
      personalIds.teamScoped ?? personalIds.global ?? null;
    const storePlanId = settledValue(storePlanIdResult);
    actingAgent = settledValue(actingAgentResult);
    keyLookupContext = { ...keyLookupContext, agentId: actingAgent?.id ?? null };
    let hasEligibleByokCredential = false;
    if (storePlanId === "BYOK") {
      const credential = await getByokOrTeamGatewayApiKeyForModelOption(
        preferredAiModelOption,
        body.byokProviderFlags,
        keyLookupContext,
      );
      const sharedKey = process.env.AI_GATEWAY_API_KEY?.trim();
      hasEligibleByokCredential = isCustomerPaidCredential(credential, sharedKey);
    }
    const haiku55Enabled = settledValue(haiku55EnabledResult) ?? false;
    const defaultContext = haiku55Enabled
      ? await getAiDefaultModelContext(keyLookupContext, true, storePlanId, body.byokProviderFlags)
      : { hasByok: false, byok: undefined, haikuDefaultEnabled: false, backgroundClaudeEnabled: false };
    const requestDefaultModelOption = getDefaultAiModelOptionForPlan(
      storePlanId,
      haiku55Enabled ? defaultContext.hasByok : hasEligibleByokCredential,
      haiku55Enabled,
      defaultContext.haikuDefaultEnabled,
      defaultContext,
    );
    const teamKeyLookupContext = { ...keyLookupContext, agentId: null };
    const serverDefaultContext: AiDefaultModelContext = defaultContext;
    const teamOpenAiOnlyContext = actingAgent !== null &&
      body.modelFromDefault === true &&
      serverDefaultContext.hasClaudeRoute === false
      ? await getAiDefaultModelContext(teamKeyLookupContext, true, storePlanId, body.byokProviderFlags)
      : null;
    const usesTeamOpenAiDefault = Boolean(teamOpenAiOnlyContext && isOpenAiOnlyPaidTeam(teamOpenAiOnlyContext));
    const selectionLookupContext = usesTeamOpenAiDefault ? teamKeyLookupContext : keyLookupContext;
    const isAuto = (id: string | null | undefined) =>
      typeof isAutoRequest === "function" && isAutoRequest(id);
    const personalAuto = isAuto(personalModelOptionId);
    const effectivePersonalModelOptionId = personalAuto ? null : personalModelOptionId;
    const autoRequested = isAuto(body.modelOptionId) ||
      (!body.modelOptionId && !body.model && personalAuto);
    const requestedModel = autoRequested || isBrowserLunaDefaultUnqualifiedHere(body, defaultContext, storePlanId)
      ? { modelOptionId: null, model: null, provider: null }
      : body;
    const modelOptionIdForTurn = resolveAgentModelPin({
      requestedModelOptionId: requestedModel.modelOptionId,
      requestedModel: requestedModel.model,
      agentModelOptionId: !autoRequested && isServerChosenDefaultTurn(body, requestedModel) ? null : actingAgent?.modelOptionId,
    });
    let selection = resolveModelSelection(
      requestedModel.provider,
      requestedModel.model,
      modelOptionIdForTurn,
      teamProviderSettings,
      body.aiFeature,
      effectivePersonalModelOptionId,
      requestDefaultModelOption,
      haiku55Enabled,
    );
    if (usesTeamOpenAiDefault) {
      selection = selectionFromModelOption(getAiModelOptionById("gpt-6-luna", true)!);
    }
    let autoSelected = false;
    if (autoRequested && !usesTeamOpenAiDefault && !actingAgent?.modelOptionId && (personalAuto || await autoModelEnabled(dbUser.id as UserId))) {
      const stepUp = chatStepUp({ message: body.message, history: body.chat_history });
      const autoPick = pickAutoModelOption({
        feature: body.aiFeature,
        settings: teamProviderSettings,
        plan: storePlanId,
        ...await resolveAutoFundingContext(selectionLookupContext, storePlanId, body.byokProviderFlags),
        planDefault: requestDefaultModelOption,
        forcedProvider: await autoForcedProvider(selectionLookupContext),
        stepUp,
      });
      if (autoPick) {
        autoSelected = true;
        selection = selectionFromModelOption(autoPick);
        if (await autoModelShadowAllowed(dbUser.id as UserId)) startAutoModelShadow({
          userId: dbUser.id as UserId,
          teamId: gatewayTags.teamId as TeamId | null | undefined ?? null,
          projectId: usageProjectId as ProjectId | null,
          chatSessionId: trustedChatSessionId,
          feature: body.aiFeature,
          message: body.message,
          history: body.chat_history,
          autoModelKey: autoPick.modelKey,
        });
      }
    }
    if (body.modelFromDefault !== true && (requestedModel.modelOptionId || requestedModel.model)) {
      let provider = selection.modelOption
        ? getAiModelDefinition(selection.modelOption.modelKey)?.provider
        : undefined;
      if (!provider && selection.provider === "openrouter") provider = "openrouter";
      if (provider && provider !== "custom" && !resolveTeamProviderEnabled(teamProviderSettings, provider)) {
        return createSseErrorResponse(
          `${getAiProviderInfo(provider)?.label ?? provider} is off for this team. Enable it in Settings > AI models > Providers.`,
          403,
        );
      }
    }
    if (selection.modelOption) {
      selection = selectionFromModelOption(
        filterModelOptionForTeam(selection.modelOption, teamProviderSettings, haiku55Enabled)
      );
    }
    if (isGrokGemini4ModelKey(selection.modelOption?.modelKey)) {
      selection = selectionFromModelOption(
        filterModelOptionForTeam(requestDefaultModelOption, teamProviderSettings, haiku55Enabled),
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
        filterModelOptionForTeam(requestDefaultModelOption, teamProviderSettings, haiku55Enabled),
      );
    }
    const haikuByok = defaultContext.byok?.provider === "openrouter" &&
      !resolveTeamProviderEnabled(teamProviderSettings, "openrouter")
      ? undefined : defaultContext.byok;
    const getSelectionApiKey = (
      selected: ModelSelection
    ) =>
      selected.modelOption?.modelKey === "claude-haiku-5-5" && haikuByok
        ? Promise.resolve(haikuByok.credential)
        : selected.modelOption
        ? getByokOrTeamGatewayApiKeyForModelOption(
          selected.modelOption,
          body.byokProviderFlags,
          selectionLookupContext
        )
        : selected.provider === "gateway"
          ? getTeamGatewayApiKey(selectionLookupContext)
          : getByokOrTeamGatewayApiKeyForProvider(
            selected.provider,
            body.byokProviderFlags,
            selectionLookupContext,
            { resolveOpenRouterWithoutFlag: false }
          );
    let byokApiKey = await getSelectionApiKey(selection);

    if (
      selection.provider === "custom" &&
      !isCustomEndpointConfig(byokApiKey)
    ) {
      selection = defaultModelSelection(
        teamProviderSettings,
        body.aiFeature,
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
          teamProviderSettings,
          body.aiFeature,
          personalModelOptionId,
          true,
          requestDefaultModelOption,
          haiku55Enabled,
        );
      } else if (!byokApiKey) {
        selection = defaultModelSelection(
          teamProviderSettings,
          body.aiFeature,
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
        filterModelOptionForTeam(requestDefaultModelOption, teamProviderSettings, haiku55Enabled),
      );
      byokApiKey = await getSelectionApiKey(selection);
    }

    if (selection.modelOption?.modelKey === "claude-haiku-5-5" && haikuByok?.provider === "openrouter") {
      selection = { ...selection, provider: "openrouter", model: "anthropic/claude-haiku-5.5" };
    }

    await assertModelAllowedForPlan(
      planGateProjectId,
      selection.modelOption,
      gatewayTags.teamId,
      byokApiKey,
    );

    const titleKeyCandidate =
      selection.provider === "openai" && typeof byokApiKey === "string"
        ? byokApiKey
        : await getByokOrTeamGatewayApiKeyForProvider(
          "openai",
          body.byokProviderFlags,
          keyLookupContext,
          { resolveOpenRouterWithoutFlag: false }
        );
    titleByokApiKey = typeof titleKeyCandidate === "string" ? titleKeyCandidate : undefined;
    streamCredential = byokApiKey;
    streamModelOption = selection.modelOption;
    const resolvedModel = selectModel(
      selection.provider,
      selection.model,
      byokApiKey,
      selection.modelOption,
      gatewayTags
    );
    if (autoSelected) {
      configureAiModelUsage(resolvedModel.model, {
        autoTokenPassModels: tokenPassModelsForSettings(teamProviderSettings),
      });
    }
    selected = {
      ...resolvedModel,
      provider: selection.provider,
      modelId: resolvedModel.resolvedModelId,
    };
  } catch (error) {
    await reportHandledChatError(error, "select-model");
    return createSseErrorResponse(errorMessage(error));
  }
  return { selected, titleByokApiKey, streamCredential, streamModelOption, gatewayTags, usageProjectId, actingAgent, teamProviderSettings, trustedChatSessionId };
}
