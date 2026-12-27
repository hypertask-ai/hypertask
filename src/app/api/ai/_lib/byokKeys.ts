import type { AgentId, ProjectId, TeamId, UserId } from "@/lib/ids";
import { wrapLanguageModel, type LanguageModel } from "ai";
import prisma from "@/lib/prisma";
import { HTPR_7732_BASETEN_BYOK_FLAG } from "@/lib/flags/definitions/htpr-7732-baseten-byok";
import { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG } from "@/lib/flags/definitions/htpr-8049-always-use-this-key";
import {
  forcedTeamKeyPauseMessage,
  isOwnKeyOnlySettings,
  modelOptionMatchesForcedKey,
} from "@/lib/ai/forcedTeamKey";
import { fallbackRunsOnOurOwnGatewayKey } from "@/lib/ai/modelFundingGuard";
import { decryptByokSecret } from "@/lib/crypto/byokCipher";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  gatewayFundingSourceForApiKey,
  isVercelAiGatewayKey,
  registerManagedGatewayKey,
  resolveAiModel,
  inheritAiModelUsage,
  configureAiModelUsage,
  aiUsageProviderForCredential,
  providerOptionsForAiModel,
  type AiGatewayFeature,
  type AiModelCredential,
  type GatewayFundingSource,
  type ModelProviderId,
} from "@/app/api/ai/_lib/modelProvider";
import {
  getAiModelDefinition,
  getAiModelOptionById,
  isHaiku55Model,
  type AiDefaultModelContext,
  type TAiModelKey,
  type TAiModelOption,
} from "@/lib/aiModelOptions";
import {
  BASETEN_MODEL_SLUGS,
  BYOK_PROVIDER_KEYS,
  getAiProviderInfo,
  isByokProviderKey,
  isByokProviderRestrictedInGdprSafeMode,
  isGdprSafeModeEnabled,
  resolveTeamProviderEnabled,
  type TByokProviderKey,
} from "@/lib/aiProviders";
import {
  parseCustomEndpointConfig,
  type CustomEndpointConfig,
} from "@/lib/ai/customEndpoint";
import { autoModelEnabled } from "@/app/api/ai/_lib/autoModel";
import {
  getAnthropicMonthlyCreditState, hypertaskGatewayFundingSourceForPlan,
  isCustomerPaidCredential,
  isPlatformAnthropicCredential,
  platformAnthropicApiKey,
  resolveAiFundingTableDecision,
  resolveHypertaskAnthropicCredential,
  type AiFundingDecision,
} from "@/app/api/ai/_lib/aiFunding";
import { MANAGED_TEAM_GATEWAY_PROVIDER } from "@/app/api/ai/_lib/managedGatewayKeys";
import { backgroundClaudeModelEnabled, haiku55ModelEnabled, storePlanIdForProject } from "@/app/api/ai/_lib/planGate";
import { previousModelForFailedStream } from "@/app/api/ai/chat/stream/modelFallback";

export type ByokProviderFlag = {
  provider?: string | null;
  enabled?: boolean | null;
  ciphertext?: string | null;
};

export type ByokLookupContext = {
  teamId?: unknown;
  trustedTeamId?: unknown;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  agentId?: AgentId | string | null;
  teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null;
};

function normalizeTeamId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

async function resolveLookupTeamId(lookup?: ByokLookupContext) {
  let teamId: TeamId | string | null = null;
  const projectId = lookup?.projectId;

  if (projectId != null) {
    const userId = lookup?.userId;
    if (!userId) return undefined;

    const project = await prisma.project.findFirst({
      where: {
        id: projectId,
        status: "Normal",
        ...getProjectWhere(userId, lookup?.agentId, lookup?.teamScope),
      },
      select: { teamId: true },
    });
    teamId = project?.teamId ?? null;
    if (!teamId) {
      if (lookup?.teamScope != null) throw new Error("Project not found or access denied");
      return undefined;
    }
  } else if (lookup?.trustedTeamId != null) {
    teamId = normalizeTeamId(lookup.trustedTeamId);
  } else {
    teamId = normalizeTeamId(lookup?.teamId);
    const userId = lookup?.userId;
    if (!teamId || !userId) return null;
    const accessibleTeam = await prisma.team.findFirst({
      where: {
        id: teamId,
        OR: [
          { googleAccount: { userId } },
          { members: { some: { userId, status: "Accepted" } } },
        ],
      },
      select: { id: true },
    });
    teamId = accessibleTeam?.id ?? null;
  }

  if (lookup?.teamScope != null && teamId !== lookup.teamScope.teamId) throw new Error("Project not found or access denied");
  return teamId;
}

async function resolveTeamByokSecret(
  provider: TByokProviderKey | typeof MANAGED_TEAM_GATEWAY_PROVIDER,
  lookup?: ByokLookupContext,
  options?: {
    includeDisabled?: boolean;
    onResolved?: (row: { id: string; updatedAt: Date; enabled: boolean; ciphertext: string | null }) => void;
  }
) {
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return undefined;

  const row = await prisma.teamByokApiKey.findUnique({
    where: { teamId_provider: { teamId, provider } },
    select: {
      enabled: true,
      ciphertext: true,
      ...(options?.onResolved ? { id: true, updatedAt: true } : {}),
      team: { select: { aiProviderSettings: true } },
    },
  });

  if ((row?.enabled || options?.includeDisabled) && row?.ciphertext?.trim()) {
    const decrypted = decryptByokSecret(row.ciphertext);
    if (isGdprSafeModeEnabled(row?.team?.aiProviderSettings)) {
      if (
        provider !== MANAGED_TEAM_GATEWAY_PROVIDER &&
        isByokProviderRestrictedInGdprSafeMode(provider)
      ) {
        return undefined;
      }
      if (
        provider === "custom" &&
        parseCustomEndpointConfig(decrypted)?.gdprCompliant !== true
      ) {
        return undefined;
      }
    }
    if (options?.onResolved) options.onResolved(row);
    return decrypted;
  }

  return undefined;
}

async function resolveAgentByokSecret(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext
) {
  const agentId =
    typeof lookup?.agentId === "string" ? lookup.agentId.trim() : "";
  if (!agentId) return undefined;

  const row = await prisma.agentByokApiKey.findUnique({
    where: { agentId_provider: { agentId, provider } },
    select: { enabled: true, ciphertext: true },
  });
  if (!row?.enabled) return undefined;

  const ciphertext = row.ciphertext?.trim();
  return ciphertext ? decryptByokSecret(ciphertext) : undefined;
}

export async function resolveAgentByokApiKey(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext
) {
  if (provider === "baseten") return undefined;
  const decrypted = await resolveAgentByokSecret(provider, lookup);
  if (!decrypted) return undefined;
  if (provider !== "custom") return decrypted;
  return parseCustomEndpointConfig(decrypted)?.apiKey;
}

async function resolveLookupPlan(lookup?: ByokLookupContext) {
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return undefined;
  return storePlanIdForProject(null, teamId);
}

async function compedProTeam(teamId: TeamId | string | null | undefined) {
  if (!teamId) return false;
  try {
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      select: { compedUntil: true, compedPlan: true },
    });
    const until = team?.compedUntil ? new Date(team.compedUntil).getTime() : NaN;
    return until > Date.now() && team?.compedPlan !== "BYOK";
  } catch {
    return false;
  }
}

function getSharedIncludedAllowanceGatewayKey(plan: string | undefined) {
  if (plan !== "Free" && plan !== "BYOK") return undefined;

  const sharedGatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  return isVercelAiGatewayKey(sharedGatewayKey)
    ? sharedGatewayKey
    : undefined;
}

export type TeamGatewayFunding = {
  apiKey: string;
  source: GatewayFundingSource;
  managedKeyId?: string;
  managedKeyUpdatedAt?: string;
};

function managedFunding(apiKey: string): TeamGatewayFunding {
  registerManagedGatewayKey(apiKey);
  return { apiKey, source: "managed" };
}

export async function resolveAiFallbackCredential(
  loadCredential: () => Promise<AiModelCredential | undefined>,
  originalError: unknown,
): Promise<AiModelCredential | undefined> {
  try {
    return await loadCredential();
  } catch {
    throw originalError;
  }
}

export class ForcedTeamKeyError extends Error {
  constructor(provider: TByokProviderKey) {
    super(forcedTeamKeyPauseMessage(provider));
    this.name = "ForcedTeamKeyError";
  }
}

export type ForcedTeamKey = { provider: TByokProviderKey; apiKey: string };

async function alwaysUseThisKeyEnabled(userId: UserId | number | null | undefined) {
  try {
    const { isFeatureEnabled } = await import("@/lib/flags");
    return await isFeatureEnabled(HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG, userId ?? 0);
  } catch {
    return false;
  }
}

export async function resolveForcedTeamKey(lookup?: ByokLookupContext): Promise<ForcedTeamKey | null> {
  if (!(await alwaysUseThisKeyEnabled(lookup?.userId))) return null;
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return null;
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { aiProviderSettings: true },
  });
  if (isOwnKeyOnlySettings(team?.aiProviderSettings)) return null;
  const row = await prisma.teamByokApiKey.findFirst({
    where: { teamId, alwaysUse: true, enabled: true },
    select: { provider: true },
  });
  if (!row || !isByokProviderKey(row.provider)) return null;
  const apiKey = await resolveTeamByokApiKey(row.provider, lookup);
  return { provider: row.provider, apiKey: apiKey ?? "" };
}

async function forcedKeyEligible(forced: ForcedTeamKey, lookup?: ByokLookupContext) {
  const plan = await resolveLookupPlan(lookup);
  if (!plan || plan === "Free") return false;
  if (forced.provider !== "baseten") return true;
  try {
    const { isFeatureEnabled } = await import("@/lib/flags");
    return await isFeatureEnabled(HTPR_7732_BASETEN_BYOK_FLAG, lookup?.userId ?? 0);
  } catch {
    return false;
  }
}

function forcedServesProvider(forced: ForcedTeamKey, provider: TByokProviderKey) {
  if (!forced.apiKey) return false;
  if (forced.provider === provider) return true;
  return forced.provider === "gateway"
    && isVercelAiGatewayKey(forced.apiKey)
    && provider !== "custom"
    && provider !== "baseten";
}

function modelByokProvider(option: { modelKey: string; source?: string }) {
  if (option.source === "custom" || option.modelKey === "custom") return "custom" as const;
  const definition = getAiModelDefinition(option.modelKey as TAiModelKey);
  if (!definition || definition.provider === "custom") return null;
  return getAiProviderInfo(definition.provider)?.byokKey ?? null;
}

export async function resolveTeamByokApiKey(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext,
  options?: { includeDisabled?: boolean }
) {
  const decrypted = await resolveTeamByokSecret(provider, lookup, options);
  if (!decrypted) return undefined;
  if (provider !== "custom") return decrypted;
  return parseCustomEndpointConfig(decrypted)?.apiKey;
}

export async function resolveTeamCustomEndpoint(
  lookup?: ByokLookupContext,
  options?: { includeDisabled?: boolean }
): Promise<CustomEndpointConfig | undefined> {
  const decrypted = await resolveTeamByokSecret("custom", lookup, options);
  return decrypted ? parseCustomEndpointConfig(decrypted) ?? undefined : undefined;
}

async function isByokProviderAllowedForLookup(
  provider: TByokProviderKey,
  lookup?: ByokLookupContext
) {
  if (!isByokProviderRestrictedInGdprSafeMode(provider)) return true;

  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return false;
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { aiProviderSettings: true },
  });
  return !isGdprSafeModeEnabled(team?.aiProviderSettings);
}

async function isCustomEndpointAllowedForLookup(
  config: CustomEndpointConfig,
  lookup?: ByokLookupContext
) {
  if (config.gdprCompliant) return true;

  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return false;
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { aiProviderSettings: true },
  });
  return !isGdprSafeModeEnabled(team?.aiProviderSettings);
}

export async function getByokApiKeyForProvider(
  provider: TByokProviderKey,
  flags?: ByokProviderFlag[] | null,
  lookup?: ByokLookupContext,
  options?: {
    resolveOpenRouterWithoutFlag?: boolean;
    resolveWithoutFlag?: boolean;
  }
) {
  const forced = await resolveForcedTeamKey(lookup);
  if (forced) {
    if (!(await forcedKeyEligible(forced, lookup))) return undefined;
    return forced.provider === provider && forced.apiKey ? forced.apiKey : undefined;
  }

  if (provider === "baseten") {
    const { isFeatureEnabled } = await import("@/lib/flags");
    if (!(await isFeatureEnabled(HTPR_7732_BASETEN_BYOK_FLAG, lookup?.userId ?? 0))) return undefined;
    const plan = await resolveLookupPlan(lookup);
    if (!plan || plan === "Free") return undefined;
    return resolveTeamByokApiKey("baseten", lookup);
  }

  if (lookup?.agentId && provider !== "custom") {
    const agentKey = await resolveAgentByokApiKey(provider, lookup);
    if (agentKey && (await isByokProviderAllowedForLookup(provider, lookup))) {
      return agentKey;
    }
  }

  const matchingFlag = flags?.find((flag) => {
    const candidate = String(flag.provider ?? "").trim().toLowerCase();
    return candidate === provider && flag.enabled;
  });

  const ciphertext = matchingFlag?.ciphertext?.trim();
  if (ciphertext) {
    const decrypted = decryptByokSecret(ciphertext);
    if (provider === "custom") {
      const config = parseCustomEndpointConfig(decrypted);
      return config && (await isCustomEndpointAllowedForLookup(config, lookup))
        ? config.apiKey
        : undefined;
    }
    if (!(await isByokProviderAllowedForLookup(provider, lookup))) {
      return undefined;
    }
    return decrypted;
  }

  const shouldResolveWithoutFlag =
    options?.resolveWithoutFlag === true ||
    (provider === "openrouter" &&
      options?.resolveOpenRouterWithoutFlag !== false);

  if (shouldResolveWithoutFlag || matchingFlag?.enabled) {
    const teamKey = await resolveTeamByokApiKey(provider, lookup);
    if (teamKey) return teamKey;
  }

  return undefined;
}

const LEGACY_GATEWAY_PROVIDERS = ["gateway", "openai", "claude"] as const;

const PLATFORM_GATEWAY_ENV_NAMES = [
  "GATEWAY_KEY_HYPERTASK",
  "GATEWAY_KEY_INNE",
  "GATEWAY_KEY_VETSAK",
  "GATEWAY_KEY_BAYBELLA",
  "GATEWAY_KEY_RODRIGO",
  "GATEWAY_KEY_D2LAW",
  "GATEWAY_KEY_PERRY",
  "GATEWAY_KEY_PUROLOGIX",
  "GATEWAY_KEY_KVWULP",
  "GATEWAY_KEY_ALLOCATOR",
  "GATEWAY_KEY_VALENTIN",
] as const;

function isPlatformManagedGatewayKey(apiKey: string): boolean {
  const normalized = apiKey.trim();
  if (!normalized.startsWith("vck_")) return false;
  return PLATFORM_GATEWAY_ENV_NAMES.some((name) => process.env[name]?.trim() === normalized);
}

export function isOurGatewayKey(apiKey: unknown): boolean {
  const normalized = typeof apiKey === "string" ? apiKey.trim() : "";
  return Boolean(normalized) && (
    normalized === process.env.AI_GATEWAY_API_KEY?.trim() || normalized === process.env.DEMO_AI_GATEWAY_API_KEY?.trim() ||
    normalized === process.env.TURBOPUFFER_EMBEDDINGS_API_KEY?.trim() || gatewayFundingSourceForApiKey(normalized) === "managed" ||
    isPlatformManagedGatewayKey(normalized)
  );
}

type GatewayKeyProvenance = { managedKeyId: string; managedKeyUpdatedAt: string };

function provenanceFromRow(row: { id: string; updatedAt: Date }): GatewayKeyProvenance | undefined {
  if (!row.id || !row.updatedAt) return undefined;
  return { managedKeyId: row.id, managedKeyUpdatedAt: row.updatedAt.toISOString() };
}

function withProvenance(
  funding: TeamGatewayFunding,
  provenance: GatewayKeyProvenance | undefined,
  includeProvenance: boolean | undefined,
): TeamGatewayFunding {
  return includeProvenance && provenance ? { ...funding, ...provenance } : funding;
}

async function retireLegacyDuplicates(
  teamId: TeamId | string | null | undefined,
  duplicates: Array<{ id: string; ciphertext: string }>,
) {
  if (!teamId || duplicates.length === 0) return;
  try {
    await prisma.teamByokApiKey.deleteMany({
      where: {
        teamId,
        provider: { in: [...LEGACY_GATEWAY_PROVIDERS] },
        OR: duplicates.map((row) => ({ id: row.id, ciphertext: row.ciphertext })),
      },
    });
  } catch {
    return;
  }
}

export async function getTeamGatewayApiKeyForProvider(
  provider: ModelProviderId,
  lookup?: ByokLookupContext
) {
  if (provider === "openrouter" || provider === "custom") return undefined;
  return (await getTeamGatewayFunding(lookup))?.apiKey;
}

export async function getTeamGatewayFunding(
  lookup?: ByokLookupContext,
  options?: { includeProvenance?: boolean },
): Promise<TeamGatewayFunding | undefined> {
  const forced = await resolveForcedTeamKey(lookup);
  if (forced) {
    if (await forcedKeyEligible(forced, lookup) && forced.provider === "gateway" && isVercelAiGatewayKey(forced.apiKey)) {
      return { apiKey: forced.apiKey, source: "customer" };
    }
    return undefined;
  }

  const plan = await resolveLookupPlan(lookup);
  if (!plan) return undefined;

  let managedLoaded = false;
  let managedEnabled = false;
  let managedKey: string | undefined;
  let managedProvenance: GatewayKeyProvenance | undefined;
  const loadManaged = async () => {
    if (managedLoaded) return;
    managedLoaded = true;
    const secret = await resolveTeamByokSecret(MANAGED_TEAM_GATEWAY_PROVIDER, lookup, {
      includeDisabled: true,
      onResolved: (row) => {
        managedEnabled = row.enabled;
        managedProvenance = provenanceFromRow(row);
      },
    });
    managedKey = isVercelAiGatewayKey(secret) ? secret : undefined;
  };

  if (plan !== "Free") {
    const sharedKey = process.env.AI_GATEWAY_API_KEY?.trim();
    const duplicates: Array<{ id: string; ciphertext: string }> = [];
    let owned: TeamGatewayFunding | undefined;
    for (const provider of LEGACY_GATEWAY_PROVIDERS) {
      let rowId = "";
      let rowCiphertext = "";
      let rowProvenance: GatewayKeyProvenance | undefined;
      const stored = await resolveTeamByokSecret(provider, lookup, {
        onResolved: (row) => {
          rowId = row.id;
          rowCiphertext = row.ciphertext?.trim() ?? "";
          rowProvenance = provenanceFromRow(row);
        },
      });
      if (!isVercelAiGatewayKey(stored)) continue;
      const shared = Boolean(sharedKey && stored === sharedKey);
      const platform = isPlatformManagedGatewayKey(stored);
      if (!shared && !platform) {
        await loadManaged();
        if (managedKey !== undefined && stored === managedKey) {
          if (managedEnabled && rowId && rowCiphertext) duplicates.push({ id: rowId, ciphertext: rowCiphertext });
          if (!managedEnabled) continue;
          if (!owned) {
            owned = withProvenance(managedFunding(managedKey), managedProvenance, options?.includeProvenance);
          }
          continue;
        }
        if (owned) continue;
        await retireLegacyDuplicates(await resolveLookupTeamId(lookup), duplicates);
        return { apiKey: stored, source: "customer" };
      }
      await loadManaged();
      if (managedEnabled && managedKey) {
        if (stored === managedKey && rowId && rowCiphertext) duplicates.push({ id: rowId, ciphertext: rowCiphertext });
        if (!owned) {
          owned = withProvenance(managedFunding(managedKey), managedProvenance, options?.includeProvenance);
        }
        continue;
      }
      if (!owned) {
        owned = shared
          ? { apiKey: stored, source: "shared" }
          : withProvenance(managedFunding(stored), rowProvenance, options?.includeProvenance);
      }
    }
    await retireLegacyDuplicates(await resolveLookupTeamId(lookup), duplicates);
    if (owned) return owned;
  }

  if (plan === "Free" || plan === "BYOK") {
    const apiKey = getSharedIncludedAllowanceGatewayKey(plan);
    return apiKey ? { apiKey, source: "shared" } : undefined;
  }

  await loadManaged();
  if (managedEnabled && managedKey) {
    return withProvenance(managedFunding(managedKey), managedProvenance, options?.includeProvenance);
  }
  if (managedKey) return undefined;

  const platformGatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  if (isVercelAiGatewayKey(platformGatewayKey) && await compedProTeam(await resolveLookupTeamId(lookup))) {
    return { apiKey: platformGatewayKey, source: "shared" };
  }

  return undefined;
}

export async function getTeamGatewayApiKey(lookup?: ByokLookupContext) {
  const forced = await resolveForcedTeamKey(lookup);
  if (forced && !(await forcedKeyEligible(forced, lookup) && forced.provider === "gateway" && isVercelAiGatewayKey(forced.apiKey))) {
    throw new ForcedTeamKeyError(forced.provider);
  }
  return (await getTeamGatewayFunding(lookup))?.apiKey;
}

async function internalCompAnthropicCredit(lookup?: ByokLookupContext, modelId?: string, plan?: AiDefaultModelContext["plan"]) {
  const teamId = await resolveLookupTeamId(lookup);
  const enabled = await import("@/app/api/ai/_lib/internalCompAnthropicFirst")
    .then(({ internalCompAnthropicFirstEnabled }) => internalCompAnthropicFirstEnabled(teamId, lookup?.userId ?? undefined))
    .catch(() => false);
  if (!enabled || (await resolveForcedTeamKey(lookup))) return null;
  const funding = await getTeamGatewayFunding(lookup);
  const hypertaskSource = funding && funding.source !== "customer" ? funding.source : undefined;
  const { route, credential, anthropicCredit } = await resolveHypertaskAnthropicCredential({
    fallbackGatewayApiKey: hypertaskSource ? funding?.apiKey : undefined,
    gatewayFundingSource: hypertaskGatewayFundingSourceForPlan(plan ?? await resolveLookupPlan(lookup), hypertaskSource),
    modelId, teamId, userId: lookup?.userId,
  });
  if (route !== "hypertask-anthropic" || !isPlatformAnthropicCredential(credential)) return null;
  const { fallbackGatewayApiKey: fallbackGatewayCredential, gatewayFundingSource } = credential;
  return { payer: "hypertask", route: "hypertask-anthropic", credential, fallbackGatewayCredential, gatewayFundingSource, anthropicCredit } as const;
}

export async function resolveAutoFundingContext(
  lookup: ByokLookupContext,
  plan: AiDefaultModelContext["plan"],
  flags?: ByokProviderFlag[] | null,
): Promise<{ payer: "customer" | "hypertask"; byokProviderFlags: ByokProviderFlag[] }> {
  if (plan === "Free" || await internalCompAnthropicCredit(lookup, undefined, plan)) return { payer: "hypertask", byokProviderFlags: [] };
  const resolvedFlags = await Promise.all(BYOK_PROVIDER_KEYS.filter((provider) => provider !== "custom").map(async (provider) => {
    const credential = await getByokApiKeyForProvider(provider, flags, lookup, { resolveWithoutFlag: true });
    return { provider, enabled: isCustomerPaidCredential(credential, process.env.AI_GATEWAY_API_KEY?.trim(), isOurGatewayKey) };
  }));
  const gateway = await getTeamGatewayFunding(lookup);
  if (gateway?.source === "customer") resolvedFlags.push({ provider: "gateway", enabled: true });
  return {
    payer: resolvedFlags.some((flag) => flag.enabled) ? "customer" : "hypertask",
    byokProviderFlags: resolvedFlags,
  };
}

export async function resolveAiFundingForRequest(args: {
  provider: TByokProviderKey;
  modelOption?: TAiModelOption;
  flags?: ByokProviderFlag[] | null;
  lookup?: ByokLookupContext;
  options?: { resolveOpenRouterWithoutFlag?: boolean };
  now?: Date;
}): Promise<AiFundingDecision | undefined> {
  const forced = await resolveForcedTeamKey(args.lookup);
  const isAnthropic =
    args.provider === "claude" ||
    (args.modelOption
      ? getAiModelDefinition(args.modelOption.modelKey)?.provider === "anthropic"
      : false);
  const anthropicCredit = await getAnthropicMonthlyCreditState(args.now);

  if (forced) {
    const plan = (await resolveLookupPlan(args.lookup)) ?? "Free";
    const servedProvider = args.modelOption ? modelByokProvider(args.modelOption) : args.provider;
    const matches = args.modelOption
      ? modelOptionMatchesForcedKey(args.modelOption, forced.provider)
      : forcedServesProvider(forced, args.provider);
    if (
      !(await forcedKeyEligible(forced, args.lookup)) ||
      !forced.apiKey ||
      !matches ||
      (servedProvider && !(await isByokProviderAllowedForLookup(servedProvider, args.lookup)))
    ) {
      throw new ForcedTeamKeyError(forced.provider);
    }
    return resolveAiFundingTableDecision({
      plan,
      forcedKey: forced,
      isAnthropicModel: isAnthropic,
      anthropicCredit,
    });
  }

  const plan = await resolveLookupPlan(args.lookup);
  if (!plan) return undefined;

  const internalComp = isAnthropic ? await internalCompAnthropicCredit(args.lookup, args.modelOption?.model, plan) : null;
  if (internalComp) return { plan, ...internalComp };

  const byokApiKey =
    plan === "Free"
      ? undefined
      : await getByokApiKeyForProvider(args.provider, args.flags, args.lookup, {
          ...args.options,
          resolveWithoutFlag: true,
        });

  if (byokApiKey && !isVercelAiGatewayKey(byokApiKey)) {
    return resolveAiFundingTableDecision({
      plan,
      customerKey: byokApiKey,
      isCustomerGateway: false,
      isAnthropicModel: isAnthropic,
      anthropicCredit,
    });
  }

  const funding = await getTeamGatewayFunding(args.lookup);
  if (funding?.source === "customer") {
    return resolveAiFundingTableDecision({
      plan,
      customerKey: funding.apiKey,
      isCustomerGateway: true,
      isAnthropicModel: isAnthropic,
      anthropicCredit,
    });
  }

  const teamId = await resolveLookupTeamId(args.lookup);
  const hypertaskSource = hypertaskGatewayFundingSourceForPlan(plan, funding?.source);
  const resolvedAnthropic = isAnthropic
    ? await resolveHypertaskAnthropicCredential({
        fallbackGatewayApiKey: funding?.apiKey,
        gatewayFundingSource: hypertaskSource,
        modelId: args.modelOption?.model,
        teamId,
        userId: args.lookup?.userId,
        now: args.now,
      })
    : null;

  if (resolvedAnthropic?.route === "hypertask-anthropic" && isPlatformAnthropicCredential(resolvedAnthropic.credential)) {
    return {
      plan,
      payer: "hypertask",
      route: "hypertask-anthropic",
      credential: resolvedAnthropic.credential,
      fallbackGatewayCredential: funding?.apiKey,
      gatewayFundingSource: hypertaskSource,
      anthropicCredit: resolvedAnthropic.anthropicCredit,
    };
  }

  return resolveAiFundingTableDecision({
    plan,
    hypertaskGatewayKey: funding?.apiKey,
    hypertaskGatewaySource: hypertaskSource,
    isAnthropicModel: isAnthropic,
    anthropicCredit: resolvedAnthropic?.anthropicCredit ?? anthropicCredit,
    anthropicApiKey: platformAnthropicApiKey(),
  });
}

export async function getByokOrTeamGatewayApiKeyForProvider(
  provider: ModelProviderId,
  flags?: ByokProviderFlag[] | null,
  lookup?: ByokLookupContext,
  options?: { resolveOpenRouterWithoutFlag?: boolean }
): Promise<AiModelCredential | undefined> {
  return getByokOrTeamGatewayApiKey(
    provider,
    flags,
    lookup,
    options
  );
}

export async function getByokOrTeamGatewayApiKey(
  provider: TByokProviderKey,
  flags?: ByokProviderFlag[] | null,
  lookup?: ByokLookupContext,
  options?: { resolveOpenRouterWithoutFlag?: boolean }
): Promise<AiModelCredential | undefined> {
  const forced = await resolveForcedTeamKey(lookup);
  if (forced) {
    if (!(await forcedKeyEligible(forced, lookup)) || !forcedServesProvider(forced, provider) ||
        !(await isByokProviderAllowedForLookup(provider, lookup))) {
      throw new ForcedTeamKeyError(forced.provider);
    }
    return forced.apiKey;
  }

  if (!(await isByokProviderAllowedForLookup(provider, lookup))) {
    return undefined;
  }

  const plan = await resolveLookupPlan(lookup);
  if (!plan) return undefined;
  const internalComp = provider === "claude" ? await internalCompAnthropicCredit(lookup, undefined, plan) : null;
  if (internalComp) return internalComp.credential;
  const byokApiKey =
    plan === "Free"
      ? undefined
      : await getByokApiKeyForProvider(
          provider,
          flags,
          lookup,
          { ...options, resolveWithoutFlag: true }
        );
  if (byokApiKey && !isVercelAiGatewayKey(byokApiKey)) return byokApiKey;

  if (provider === "openrouter" || provider === "custom") return undefined;

  if (isVercelAiGatewayKey(byokApiKey)) {
    const fromFlag = flags?.some((flag) => String(flag.provider ?? "").trim().toLowerCase() === provider && flag.enabled && String(flag.ciphertext ?? "").trim());
    if (isPlatformManagedGatewayKey(byokApiKey)) registerManagedGatewayKey(byokApiKey);
    if (!fromFlag) {
      const funding = await getTeamGatewayFunding(lookup);
      if (funding?.apiKey === byokApiKey) {
        if (provider === "claude" && funding.source !== "customer") {
          const teamId = await resolveLookupTeamId(lookup);
          const resolved = await resolveHypertaskAnthropicCredential({
            fallbackGatewayApiKey: funding.apiKey,
            gatewayFundingSource: funding.source,
            teamId,
            userId: lookup?.userId,
          });
          return resolved.credential;
        }
        return funding.apiKey;
      }
    }
    return byokApiKey;
  }

  if (provider === "claude") {
    const funding = await getTeamGatewayFunding(lookup);
    if (funding?.source === "customer") return funding.apiKey;
    const teamId = await resolveLookupTeamId(lookup);
    const resolved = await resolveHypertaskAnthropicCredential({
      fallbackGatewayApiKey: funding?.apiKey,
      gatewayFundingSource: hypertaskGatewayFundingSourceForPlan(plan, funding?.source),
      teamId,
      userId: lookup?.userId,
    });
    return resolved.credential;
  }

  return getTeamGatewayApiKey(lookup);
}

export async function getByokOrTeamGatewayApiKeyForModelOption(
  option: TAiModelOption,
  flags?: ByokProviderFlag[] | null,
  lookup?: ByokLookupContext
): Promise<AiModelCredential | undefined> {
  const forced = await resolveForcedTeamKey(lookup);
  if (forced) {
    const servedProvider = modelByokProvider(option);
    if (!(await forcedKeyEligible(forced, lookup)) || !forced.apiKey || !modelOptionMatchesForcedKey(option, forced.provider) ||
        (servedProvider && !(await isByokProviderAllowedForLookup(servedProvider, lookup)))) {
      throw new ForcedTeamKeyError(forced.provider);
    }
    if (forced.provider === "custom") {
      const config = await resolveTeamCustomEndpoint(lookup);
      if (!config) throw new ForcedTeamKeyError(forced.provider);
      return config;
    }
    if (forced.provider === "baseten") {
      return {
        kind: "baseten",
        apiKey: forced.apiKey,
        modelKey: option.modelKey as keyof typeof BASETEN_MODEL_SLUGS,
      };
    }
    return forced.apiKey;
  }

  if (option.source === "custom") {
    const plan = await resolveLookupPlan(lookup);
    if (!plan || plan === "Free") return undefined;
    return resolveTeamCustomEndpoint(lookup);
  }

  if (Object.hasOwn(BASETEN_MODEL_SLUGS, option.modelKey)) {
    const basetenKey = await getByokApiKeyForProvider("baseten", undefined, lookup);
    if (basetenKey) {
      const definition = getAiModelDefinition(option.modelKey);
      const providerInfo = definition && definition.provider !== "custom"
        ? getAiProviderInfo(definition.provider)
        : undefined;
      const teamId = await resolveLookupTeamId(lookup);
      const team = teamId ? await prisma.team.findUnique({
        where: { id: teamId },
        select: { aiProviderSettings: true },
      }) : null;
      if (providerInfo && team && resolveTeamProviderEnabled(team.aiProviderSettings, providerInfo.key)) {
        const nativeKey = await getByokApiKeyForProvider(providerInfo.byokKey, flags, lookup, { resolveWithoutFlag: true });
        if (!nativeKey) {
          const funding = await getTeamGatewayFunding(lookup);
          if (funding?.source === "customer") return funding.apiKey;
          return {
            kind: "baseten",
            apiKey: basetenKey,
            modelKey: option.modelKey as keyof typeof BASETEN_MODEL_SLUGS,
          };
        }
      }
    }
  }

  if (option.modelKey === "deepseek-v4.1-flash-fast") {
    if (!(await isByokProviderAllowedForLookup("deepseek", lookup))) return undefined;
    const key = await getByokOrTeamGatewayApiKey("deepseek", flags, lookup);
    if (isVercelAiGatewayKey(key)) return key;
    const teamKey = await resolveTeamByokApiKey("deepseek", lookup);
    return isVercelAiGatewayKey(teamKey) ? teamKey : getTeamGatewayApiKey(lookup);
  }

  const definition = getAiModelDefinition(option.modelKey);
  const providerInfo =
    definition && definition.provider !== "custom"
      ? getAiProviderInfo(definition.provider)
      : undefined;

  if (providerInfo) {
    return getByokOrTeamGatewayApiKey(
      providerInfo.byokKey,
      flags,
      lookup
    );
  }

  return getTeamGatewayApiKey(lookup);
}

async function isAnthropicDisabledForLookup(lookup: ByokLookupContext) {
  const teamId = await resolveLookupTeamId(lookup);
  if (!teamId) return false;
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { aiProviderSettings: true } });
  return !resolveTeamProviderEnabled(team?.aiProviderSettings, "anthropic");
}

async function teamOpenRouterEnabled(lookup: ByokLookupContext) {
  const teamId = await resolveLookupTeamId(lookup);
  const team = teamId ? await prisma.team.findUnique({ where: { id: teamId }, select: { aiProviderSettings: true } }) : null;
  return resolveTeamProviderEnabled(team?.aiProviderSettings, "openrouter");
}

export async function getOpenAiOnlyDefaultContext(lookup: ByokLookupContext, plan?: AiDefaultModelContext["plan"], suppliedFlags?: ByokProviderFlag[] | null, prefetchedKeys?: Partial<Record<"claude" | "gateway" | "openrouter", Promise<string | undefined>>>) {
  const storePlanId = plan ?? await storePlanIdForProject(lookup.projectId, normalizeTeamId(lookup.trustedTeamId ?? lookup.teamId));
  if (storePlanId !== "Pro" && storePlanId !== "AI") return { openaiOnlyDefaultEnabled: true, hasDirectOpenAiKey: false, hasClaudeRoute: false };
  const teamLookup: ByokLookupContext = { ...lookup, agentId: null };
  const requestKey = (provider: "claude" | "gateway" | "openrouter") => prefetchedKeys?.[provider] ?? getByokApiKeyForProvider(provider, suppliedFlags, lookup, { resolveWithoutFlag: true });
  const [storedTeamKey, claudeKey, gatewayKey, openrouterKey, managedGatewaySecret, lunaCredential] = await Promise.all([
    getByokApiKeyForProvider("openai", undefined, teamLookup, { resolveWithoutFlag: true }),
    requestKey("claude"), requestKey("gateway"), requestKey("openrouter"),
    resolveTeamByokSecret(MANAGED_TEAM_GATEWAY_PROVIDER, teamLookup),
    getByokOrTeamGatewayApiKeyForModelOption(getAiModelOptionById("gpt-6-luna")!, suppliedFlags, lookup).catch((error) => {
      if (error instanceof ForcedTeamKeyError) return undefined;
      throw error;
    }),
  ]);
  const hasClaudeRoute = Boolean(claudeKey) || Boolean(gatewayKey) || (Boolean(openrouterKey) && await teamOpenRouterEnabled(lookup)) || isVercelAiGatewayKey(storedTeamKey) || isVercelAiGatewayKey(managedGatewaySecret);
  const lunaRunsOnStoredDirectTeamKey = typeof storedTeamKey === "string" && !isVercelAiGatewayKey(storedTeamKey) && lunaCredential === storedTeamKey;
  return { openaiOnlyDefaultEnabled: true, hasDirectOpenAiKey: lunaRunsOnStoredDirectTeamKey, hasClaudeRoute };
}

export async function getAiDefaultModelContext(lookup: ByokLookupContext, haiku55Enabled?: boolean, plan?: AiDefaultModelContext["plan"], suppliedFlags?: ByokProviderFlag[] | null) {
  const haikuDefaultEnabled = true; const enabled = true;
  const [backgroundClaudeEnabled, storePlanId, ownModelsOnly] = await Promise.all([
    Promise.resolve(backgroundClaudeModelEnabled?.(lookup.userId)).then((v) => v ?? false),
    plan !== undefined ? Promise.resolve(plan) : storePlanIdForProject(lookup.projectId, normalizeTeamId(lookup.trustedTeamId ?? lookup.teamId)),
    autoModelEnabled(lookup.userId),
  ]);
  const canCheckByok = Boolean(storePlanId && storePlanId !== "Free");
  const sharedKeys = canCheckByok ? { claude: getByokApiKeyForProvider("claude", undefined, lookup, { resolveWithoutFlag: true }), gateway: getByokApiKeyForProvider("gateway", undefined, lookup, { resolveWithoutFlag: true }), openrouter: getByokApiKeyForProvider("openrouter", undefined, lookup, { resolveWithoutFlag: true }) } : undefined;
  const [compCredit, anthropicDisabled, claudeCred, gatewayCred, openrouterCred, openAiOnlyContext] = await Promise.all([
    canCheckByok ? internalCompAnthropicCredit(lookup, undefined, storePlanId) : Promise.resolve(null),
    backgroundClaudeEnabled ? isAnthropicDisabledForLookup(lookup) : Promise.resolve(false),
    sharedKeys ? sharedKeys.claude : Promise.resolve(undefined),
    sharedKeys ? sharedKeys.gateway : Promise.resolve(undefined),
    sharedKeys ? sharedKeys.openrouter : Promise.resolve(undefined),
    getOpenAiOnlyDefaultContext(lookup, storePlanId, suppliedFlags, suppliedFlags === undefined ? sharedKeys : undefined),
  ]);
  const byok = canCheckByok && !compCredit ? (claudeCred ? { provider: "claude" as const, credential: claudeCred } : gatewayCred ? { provider: "gateway" as const, credential: gatewayCred } : openrouterCred ? { provider: "openrouter" as const, credential: openrouterCred } : undefined) : undefined;
  return { haiku55Enabled: enabled, haikuDefaultEnabled, backgroundClaudeEnabled, anthropicDisabled, plan: storePlanId, hasByok: Boolean(byok), byok, ownModelsOnly, ...openAiOnlyContext };
}

export function resolveAutomaticAiModel(
  provider: ModelProviderId,
  modelId: string,
  credential: AiModelCredential | undefined,
  context: { haiku55Enabled: boolean; lookup: ByokLookupContext; feature: AiGatewayFeature },
): LanguageModel {
  const model = resolveAiModel(provider, modelId, credential);
  if (!context.haiku55Enabled || !isHaiku55Model(modelId)) return model;

  const wrapped = wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params }) => {
        try {
          return await doGenerate();
        } catch (error) {
          const sameModelRetry = !params.abortSignal?.aborted && Boolean(await backgroundClaudeModelEnabled?.(context.lookup.userId));
          if (params.abortSignal?.aborted || !previousModelForFailedStream(modelId, error, false, false, true, sameModelRetry)) throw error;
          if (sameModelRetry) {
            console.warn("[ai-model-fallback] retry on the same model", { model: modelId });
            try {
              return await doGenerate();
            } catch (retryError) {
              console.error("[ai-model-fallback] failed again; not switching to another model", { model: modelId });
              throw retryError;
            }
          }
          const teamId = await resolveLookupTeamId(context.lookup);
          if (!teamId) throw error;
          const team = await prisma.team.findUnique({
            where: { id: teamId },
            select: { aiProviderSettings: true },
          });
          if (!team || !resolveTeamProviderEnabled(team.aiProviderSettings, "openai")) throw error;
          const forced = await resolveForcedTeamKey(context.lookup);
          if (forced) throw new ForcedTeamKeyError(forced.provider);
          const option = getAiModelOptionById("gpt-6-luna")!;
          const fallbackCredential = await resolveAiFallbackCredential(
            () => getByokOrTeamGatewayApiKeyForModelOption(option, undefined, context.lookup), error,
          );
          if (fallbackRunsOnOurOwnGatewayKey(fallbackCredential)) {
            console.warn("[ai-model-fallback] failed; fallback would run on our own gateway key, so the error stands", { model: modelId, fallback: option.model });
            throw error;
          }
          const fallback = resolveAiModel("openai", option.model, fallbackCredential, option);
          inheritAiModelUsage(fallback, wrapped);
          configureAiModelUsage(fallback, { provider: aiUsageProviderForCredential("openai", fallbackCredential, option) });
          const providerOptions = providerOptionsForAiModel(fallback, context.feature, {
            teamId,
            projectId: context.lookup.projectId,
            userId: context.lookup.userId,
          }, option);
          return (fallback as ReturnType<typeof wrapLanguageModel>).doGenerate({
            ...params,
            providerOptions: providerOptions ?? {},
          });
        }
      },
    },
  });
  inheritAiModelUsage(wrapped, model);
  return wrapped;
}
