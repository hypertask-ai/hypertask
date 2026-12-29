import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import { ensureHtpr7038ModelReset } from "@/lib/ai/htpr7038ModelReset";
import { isPlatformAnthropicCredential } from "@/app/api/ai/_lib/aiFunding";
import { getTeamGatewayFunding, isOurGatewayKey } from "@/app/api/ai/_lib/byokKeys";
import type { AiGatewayTags } from "@/app/api/ai/_lib/modelProvider";
import { filterModelOptionForTeam } from "@/app/api/ai/_lib/providerGate";
import { defaultAiModelOption, getAiModelOptionById, resolveAiModelOption, type TAiModelOption } from "@/lib/aiModelOptions";
import { getAiModelPreferenceIds, type TAiModelPreferenceSurface, type TAiModelPreferences } from "@/lib/aiModelPreferences";
import prisma from "@/lib/prisma";
import { resolveUserFacingModelOption, type UserFacingModelFeature } from "@/lib/systemModelLadder";
import type { ProviderId } from "./editorAiPrompts";

export const DEFAULT_PROVIDER: ProviderId = "openai";

export async function nativeSearchForSelection(provider: string, apiKey: unknown, teamId?: unknown) {
  if (isPlatformAnthropicCredential(apiKey)) {
    const team = typeof teamId === "string" ? teamId : "";
    let on = false;
    try { if (team) { const { remainingSpendPathEnabled } = await import("@/app/api/ai/_lib/planAllowancePolicy"); on = typeof remainingSpendPathEnabled === "function" && await remainingSpendPathEnabled(team); } } catch { on = false; }
    return (provider === "claude" || provider === "openai") && !on;
  }
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  const team = typeof teamId === "string" ? teamId : "";
  let on = false;
  try { if (team) { const { remainingSpendPathEnabled } = await import("@/app/api/ai/_lib/planAllowancePolicy"); on = typeof remainingSpendPathEnabled === "function" && await remainingSpendPathEnabled(team); } } catch { on = false; }
  let ours = typeof isOurGatewayKey === "function" && isOurGatewayKey(key);
  if (on && !ours && key && team && typeof getTeamGatewayFunding === "function") {
    const funding = await getTeamGatewayFunding({ trustedTeamId: team }).catch((error: unknown) => {
      console.warn("[ai/editor-selection] Could not load the team gateway funding", error instanceof Error ? error.name : "unknown");
      return undefined;
    });
    ours = Boolean(funding && funding.apiKey === key && funding.source !== "customer");
  }
  return (provider === "claude" || provider === "openai") && !(on && !(Boolean(key) && !ours));
}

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

export function selectionFromModelOption(option: TAiModelOption): {
  provider: ProviderId;
  model: string;
  modelOption: TAiModelOption;
} {
  return {
    provider: option.source,
    model: option.model,
    modelOption: option,
  };
}

export function defaultModelSelection(
  settings?: unknown,
  feature: UserFacingModelFeature = "taskWriter",
  personalModelOptionId?: string | null,
  customEndpointConfigured = true,
  defaultModelOption = defaultAiModelOption,
  haiku55Enabled = defaultModelOption.modelKey === "claude-haiku-5-5",
) {
  const option = resolveUserFacingModelOption(
    feature,
    settings,
    personalModelOptionId,
    { customEndpointConfigured, defaultModelOption, haiku55Enabled }
  );
  if (!option) throw new Error("This AI feature is turned off for your team");
  return selectionFromModelOption(filterModelOptionForTeam(resolveAiModelOption([option.id], defaultModelOption, haiku55Enabled), settings, haiku55Enabled));
}

export function resolveTaskWriterSelection(
  sourceSelected?: string | null,
  modelSelected?: string | null,
  modelOptionId?: string | null,
  defaultModelOption = defaultAiModelOption,
  haiku55Enabled = defaultModelOption.modelKey === "claude-haiku-5-5",
): { provider: ProviderId; model: string; modelOption?: TAiModelOption } {
  const provider = normalizeProvider(sourceSelected);
  const requestedModel = modelSelected?.trim();

  if (provider === "openrouter") {
    return requestedModel
      ? { provider, model: requestedModel }
      : defaultModelSelection(
          undefined,
          "taskWriter",
          undefined,
          true,
          defaultModelOption,
          haiku55Enabled,
        );
  }

  const modelOption =
    getAiModelOptionById(modelOptionId, haiku55Enabled) ?? getAiModelOptionById(requestedModel, haiku55Enabled);
  if (modelOption) {
    return selectionFromModelOption(resolveAiModelOption([modelOption.id], defaultModelOption, haiku55Enabled));
  }

  return defaultModelSelection(
    undefined,
    "taskWriter",
    undefined,
    true,
    defaultModelOption,
    haiku55Enabled,
  );
}

export function normalizeGatewayTeamId(value: unknown): TeamId | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed as TeamId : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value) as TeamId;
  }
  return null;
}

export function gatewayTagsForLookup(args?: {
  teamId?: unknown;
  projectId?: ProjectId | null;
  userId?: UserId | null;
}): AiGatewayTags | undefined {
  const teamId = normalizeGatewayTeamId(args?.teamId);
  const projectId = args?.projectId ?? null;
  const userId = args?.userId ?? null;
  if (!teamId && projectId == null && userId == null) return undefined;
  return { teamId, projectId, userId };
}

const PERSONAL_MODEL_SURFACES: Partial<
  Record<UserFacingModelFeature, TAiModelPreferenceSurface>
> = {
  aiChat: "aiChat",
  taskWriter: "taskWriter",
  writeWithAi: "writeWithAi",
  improveWriting: "improveWriting",
  askAi: "askAi",
};

export async function getPersonalModelOptionId(
  userId: UserId | number | null | undefined,
  teamId: TeamId | string | null,
  feature: UserFacingModelFeature
) {
  const surface = PERSONAL_MODEL_SURFACES[feature];
  if (!userId || !surface) return null;
  await ensureHtpr7038ModelReset(userId);
  const userSetting = await prisma.userSetting.findUnique({
    where: { userId },
    select: { aiModelPreferences: true },
  });
  const ids = getAiModelPreferenceIds(
    userSetting?.aiModelPreferences as TAiModelPreferences | null | undefined,
    surface,
    teamId as TeamId | null
  );
  return ids.teamScoped ?? ids.global ?? null;
}
