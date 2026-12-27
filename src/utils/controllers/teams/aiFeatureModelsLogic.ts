import { filterModelOptionForTeam } from "@/app/api/ai/_lib/providerGate";
import {
  AI_FEATURES,
  getAiFeatureModelOverride,
  isAiFeature,
  isAiFeatureEnabled,
  isAiFeatureModelAllowed,
  isAiFeatureModelEnabled,
  resetAiFeatureSettings,
  resolveImageModel,
  resolveSystemModel,
  resolveUserFacingModelOption,
  updateAiFeatureModelSettings,
  updateAiFeatureToggleSettings,
  type AiFeature,
  type ModelAiFeature,
  type SystemFeature,
  type UserFacingModelFeature,
} from "@/lib/systemModelLadder";
import {
  isDictationProvider,
  resolveDictationProvider,
  updateDictationProviderSettings,
} from "@/lib/dictationProvider";
import { getDefaultAiModelOptionForPlan, type AiDefaultModelContext, getAiModelOptionById, resolveAiModelOption, isGrokGemini4ModelKey } from "@/lib/aiModelOptions";

function effectiveModel(
  feature: AiFeature,
  settings: unknown,
  customEndpointConfigured: boolean,
  haiku55Enabled = false,
  context: AiDefaultModelContext = {},
): string | null {
  const enabledSettings = updateAiFeatureToggleSettings(
    settings,
    feature,
    true,
  );
  const kind = AI_FEATURES[feature].modelKind;
  if (kind === "none") return null;
  if (kind === "fast") {
    return (
      resolveSystemModel(feature as SystemFeature, enabledSettings, haiku55Enabled, context)?.model ??
      null
    );
  }
  if (kind === "image") {
    return resolveImageModel(enabledSettings)?.key ?? null;
  }
  const option = resolveUserFacingModelOption(
    feature as UserFacingModelFeature,
    enabledSettings,
    null,
    { customEndpointConfigured, haiku55Enabled, ...context, ...(haiku55Enabled ? { defaultModelOption: getDefaultAiModelOptionForPlan(context.plan, context.hasByok, true, context.haikuDefaultEnabled, context) } : {}) },
  );
  const planDefault = getDefaultAiModelOptionForPlan(context.plan, context.hasByok, haiku55Enabled, context.haikuDefaultEnabled, context);
  const resolved = option ? filterModelOptionForTeam(resolveAiModelOption(
    [option.id],
    planDefault,
    haiku55Enabled,
  ), settings, haiku55Enabled) : null;
  if (resolved && isGrokGemini4ModelKey(resolved.modelKey)) {
    return filterModelOptionForTeam(planDefault, settings, haiku55Enabled).id;
  }
  return resolved?.id ?? null;
}

function featureRow(
  feature: AiFeature,
  settings: unknown,
  customEndpointConfigured: boolean,
  haiku55Enabled = false,
  context: AiDefaultModelContext = {},
) {
  const kind = AI_FEATURES[feature].modelKind;
  const savedOverride =
    kind === "none"
      ? null
      : getAiFeatureModelOverride(feature as ModelAiFeature, settings, haiku55Enabled);

  const savedModelKey = getAiModelOptionById(savedOverride)?.modelKey;
  const override = isGrokGemini4ModelKey(savedModelKey)
    ? null : savedOverride;

  return {
    enabled: isAiFeatureEnabled(feature, settings),
    model:
      override && isAiFeatureModelAllowed(feature as ModelAiFeature, override, haiku55Enabled)
        ? isAiFeatureModelEnabled(
            feature as ModelAiFeature,
            override,
            settings,
            customEndpointConfigured,
            haiku55Enabled,
          )
          ? override
          : null
        : null,
    effectiveModel: effectiveModel(
      feature,
      settings,
      customEndpointConfigured,
      haiku55Enabled,
      context,
    ),
    ...(feature === "dictation"
      ? { provider: resolveDictationProvider(settings) }
      : {}),
  };
}

export function featureModelsResponse(
  settings: unknown,
  customEndpointConfigured: boolean,
  haiku55Enabled = false,
  context: AiDefaultModelContext = {},
) {
  return Object.fromEntries(
    (Object.keys(AI_FEATURES) as AiFeature[]).map((feature) => [
      feature,
      featureRow(feature, settings, customEndpointConfigured, haiku55Enabled, context),
    ]),
  );
}

type AiFeatureSettingsUpdate =
  | { ok: true; buildNextSettings: (settings: unknown) => Record<string, unknown> }
  | { ok: false; message: string };

export function resolveAiFeatureSettingsUpdate(
  input: { feature?: unknown; model?: unknown; enabled?: unknown; provider?: unknown; reset?: unknown },
  customEndpointConfigured: boolean,
  haiku55Enabled: boolean,
): AiFeatureSettingsUpdate {
  const { feature, model: requestedModel, enabled, provider, reset } = input;
  if (reset === true) return { ok: true, buildNextSettings: resetAiFeatureSettings };
  if (!isAiFeature(feature)) return { ok: false, message: "Invalid feature" };

  if (feature === "dictation" && provider !== undefined) {
    if (!isDictationProvider(provider)) return { ok: false, message: "Invalid dictation provider" };
    return { ok: true, buildNextSettings: (settings) => updateDictationProviderSettings(settings, provider) };
  }
  if (typeof enabled === "boolean" && requestedModel === undefined) {
    return { ok: true, buildNextSettings: (settings) => updateAiFeatureToggleSettings(settings, feature, enabled) };
  }
  if (feature === "dictation") return { ok: false, message: "Dictation does not use a model" };
  if (requestedModel === undefined) return { ok: false, message: "model required" };

  const selectedModel = typeof requestedModel === "string" ? requestedModel.trim() : requestedModel;
  const selectedModelKey = typeof selectedModel === "string" ? getAiModelOptionById(selectedModel)?.modelKey : undefined;
  const normalizedModel = isGrokGemini4ModelKey(selectedModelKey) ? null : selectedModel;
  if (
    normalizedModel !== null &&
    normalizedModel !== "" &&
    !isAiFeatureModelAllowed(feature, normalizedModel, haiku55Enabled)
  ) {
    return { ok: false, message: "Invalid model for feature" };
  }
  if (
    typeof normalizedModel === "string" &&
    getAiModelOptionById(normalizedModel)?.source === "custom" &&
    !customEndpointConfigured
  ) {
    return { ok: false, message: "Configure an available custom endpoint before selecting it" };
  }
  return { ok: true, buildNextSettings: (settings) => updateAiFeatureModelSettings(settings, feature, normalizedModel || null) };
}
