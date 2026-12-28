import { INCLUDED_WITH_HYPERTASK_GATEWAY_TAG } from "@/lib/aiUsageClassification";
import { isHaiku55Model } from "@/lib/aiModelOptions";
import type { aiAllowancePeriod, TeamAllowancePolicy } from "@/lib/aiAllowancePolicy";
import type { TeamId, UserId } from "@/lib/ids";
import type { getRedis } from "@/lib/redis";
import {
  GATEWAY_BASE_URL,
  finiteNonNegative,
  usdToMicroUsd,
  type BilledCall,
  type EffectiveAccountingSource,
} from "./billedAllowance";

export const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;
const RESERVATION_SAFETY_USD = 0.01;
const RESERVATION_SAFETY_MULTIPLIER = 1.5;

export type AllowanceLane = "visible" | "system";

export type ModelPricing = {
  inputUsdPerToken: number;
  outputUsdPerToken: number;
  longRequest?: {
    tokenThreshold: number;
    inputUsdPerToken: number;
    outputUsdPerToken: number;
  };
};

export const CACHE_READ_INPUT_MULTIPLIER = 0.1;
export const CACHE_WRITE_INPUT_MULTIPLIER = 1.25;

export function modelCostUsd(
  pricing: ModelPricing,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
): number {
  const input = Math.max(inputTokens, 0);
  const output = Math.max(outputTokens, 0);
  const cacheRead = Math.min(Math.max(cacheReadTokens || 0, 0), input);
  const cacheWrite = Math.min(Math.max(cacheWriteTokens || 0, 0), input - cacheRead);
  const rates = pricing.longRequest && input + output > pricing.longRequest.tokenThreshold
    ? pricing.longRequest
    : pricing;
  const plainInput = input - cacheRead - cacheWrite;
  return (
    (plainInput +
      cacheRead * CACHE_READ_INPUT_MULTIPLIER +
      cacheWrite * CACHE_WRITE_INPUT_MULTIPLIER) *
      rates.inputUsdPerToken +
    output * rates.outputUsdPerToken
  );
}

export type GatewayUsage = {
  inputTokens: { total?: number; cacheRead?: number; cacheWrite?: number };
  outputTokens: { total?: number };
};

export function teamTagFromProviderOptions(providerOptions: unknown): string | null {
  if (!providerOptions || typeof providerOptions !== "object") return null;
  const gateway = (providerOptions as { gateway?: unknown }).gateway;
  if (!gateway || typeof gateway !== "object") return null;
  const tags = (gateway as { tags?: unknown }).tags;
  if (!Array.isArray(tags)) return null;

  const teamIds = tags.flatMap((tag) => {
    if (typeof tag !== "string") return [];
    const match = /^team:(.+)$/.exec(tag.trim());
    return match?.[1] ? [match[1]] : [];
  });
  return teamIds.length === 1 ? teamIds[0] : null;
}

export function userIdFromProviderOptions(providerOptions: unknown): number | null {
  const tags = (providerOptions as { gateway?: { tags?: unknown } } | null)?.gateway?.tags;
  if (!Array.isArray(tags)) return null;
  const userIds = tags.flatMap((tag) => {
    const match = typeof tag === "string" ? /^user:(\d+)$/.exec(tag.trim()) : null;
    return match ? [Number(match[1])] : [];
  });
  return userIds.length === 1 ? userIds[0] : null;
}

export function allowanceLaneFromProviderOptions(
  providerOptions: unknown,
): AllowanceLane {
  if (!providerOptions || typeof providerOptions !== "object") return "visible";
  const gateway = (providerOptions as { gateway?: unknown }).gateway;
  if (!gateway || typeof gateway !== "object") return "visible";
  const tags = (gateway as { tags?: unknown }).tags;
  if (!Array.isArray(tags)) return "visible";
  return tags.includes(INCLUDED_WITH_HYPERTASK_GATEWAY_TAG)
    ? "system"
    : "visible";
}

function estimatePromptTokenUpperBound(prompt: unknown): number {
  return Buffer.byteLength(JSON.stringify(prompt ?? ""), "utf8");
}

export function estimateReservationMicroUsd(args: {
  maxOutputTokens?: number;
  pricing: ModelPricing;
  prompt: unknown;
}): number {
  const inputTokens = estimatePromptTokenUpperBound(args.prompt);
  const outputTokens = Math.max(
    1,
    Math.ceil(args.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS),
  );
  const estimatedUsd = modelCostUsd(args.pricing, inputTokens, outputTokens);
  return usdToMicroUsd(
    estimatedUsd * RESERVATION_SAFETY_MULTIPLIER + RESERVATION_SAFETY_USD,
  );
}

export function inputOnlyMicroUsd(pricing: ModelPricing, prompt: unknown): number {
  return usdToMicroUsd(
    modelCostUsd(pricing, estimatePromptTokenUpperBound(prompt), 0),
  );
}

export function settledUsageMicroUsd(
  usage: GatewayUsage | undefined,
  pricing: ModelPricing,
  reservedMicroUsd: number,
  inputOnlyBeforeOutputMicroUsd: number | null = null,
): number {
  const inputTokens = usage?.inputTokens.total;
  const outputTokens = usage?.outputTokens.total;
  if (
    typeof inputTokens !== "number" ||
    !Number.isFinite(inputTokens) ||
    typeof outputTokens !== "number" ||
    !Number.isFinite(outputTokens)
  ) {
    return inputOnlyBeforeOutputMicroUsd === null
      ? reservedMicroUsd
      : Math.min(inputOnlyBeforeOutputMicroUsd, reservedMicroUsd);
  }
  const actualUsd = modelCostUsd(
    pricing,
    inputTokens,
    outputTokens,
    usage?.inputTokens.cacheRead,
    usage?.inputTokens.cacheWrite,
  );
  return usdToMicroUsd(actualUsd);
}

export type AllowanceDriftContext = {
  mode: "legacy" | "plan";
  monthlyUsd: number;
  fundingSource: "managed" | "shared" | "demo" | "unknown";
  fundingChanged?: boolean;
};

export type PlanAllowanceReservation = {
  id: string;
  scopes: Array<{ committedKey: string; reservationsKey: string; ttlSeconds: number }>;
  billedCall?: BilledCall;
};

export type AllowanceReservation = {
  amountMicroUsd: number;
  committedKey: string;
  id: string;
  inputOnlyMicroUsd: number | null;
  pricing: ModelPricing;
  recentSettledKey: string;
  reservationsKey: string;
  ttlSeconds: number;
  scopes?: PlanAllowanceReservation;
  billedCall?: BilledCall;
};

export type AllowanceScope = {
  reason: "month" | "day" | "demo";
  cap: number;
  pairs: Array<{ committedKey: string; reservationsKey: string }>;
  pendingKey?: string;
  writeIndex: number;
  ttlSeconds: number;
  source?: EffectiveAccountingSource;
  seedKey?: string;
  field?: "visible" | "system" | "total";
  endsAt?: number;
  billedTtlSeconds?: number;
};

export function gatewayCatalogModelSlug(modelSlug: string): string {
  if (isHaiku55Model(modelSlug)) return "anthropic/claude-haiku-5.5";
  return modelSlug.startsWith("xai/")
    ? `spacexai/${modelSlug.slice("xai/".length)}`
    : modelSlug;
}

export function gatewayPricingLookupSlugs(modelSlug: string): string[] {
  const catalogSlug = gatewayCatalogModelSlug(modelSlug);
  const slugs = [catalogSlug];
  if (modelSlug !== catalogSlug) slugs.push(modelSlug);
  if (modelSlug.startsWith("spacexai/")) {
    slugs.push(`xai/${modelSlug.slice("spacexai/".length)}`);
  }
  return slugs;
}

export function gatewayPricingFromPayload(payload: { data?: unknown }): Map<string, ModelPricing> {
  if (!Array.isArray(payload.data)) {
    throw new Error("AI Gateway model pricing response is invalid");
  }

  const models = new Map<string, ModelPricing>();
  for (const value of payload.data) {
    if (!value || typeof value !== "object") continue;
    const row = value as { id?: unknown; pricing?: unknown };
    if (
      typeof row.id !== "string" ||
      !row.pricing ||
      typeof row.pricing !== "object"
    ) {
      continue;
    }
    const pricing = row.pricing as { input?: unknown; output?: unknown };
    const inputUsdPerToken = finiteNonNegative(pricing.input);
    const outputUsdPerToken = finiteNonNegative(pricing.output);
    if (inputUsdPerToken === null || outputUsdPerToken === null) continue;
    models.set(row.id, { inputUsdPerToken, outputUsdPerToken });
  }
  return models;
}

export function tierFloorPricing(
  modelSlug: string,
  models: Map<string, ModelPricing>,
): ModelPricing | null {
  const tier = /^openai\/gpt-6(?:\.\d+)?-(luna|sol|astra)$/.exec(modelSlug)?.[1]
    ?? (/^anthropic\/claude-opus-5[.-]\d+$/.test(modelSlug) ? "opus" : null);
  if (tier) {
    const floor = tier === "luna"
      ? { inputUsdPerToken: 0.00001, outputUsdPerToken: 0.00004 }
      : tier === "sol"
        ? { inputUsdPerToken: 0.00002, outputUsdPerToken: 0.00008 }
        : { inputUsdPerToken: 0.00003, outputUsdPerToken: 0.00012 };
    for (const [slug, price] of models) {
      const sameTier = tier === "opus"
        ? /^anthropic\/claude-opus-/.test(slug)
        : /^openai\/gpt-[\d.]+-(luna|sol|astra)$/.exec(slug)?.[1] === tier;
      if (!sameTier) continue;
      floor.inputUsdPerToken = Math.max(floor.inputUsdPerToken, price.inputUsdPerToken);
      floor.outputUsdPerToken = Math.max(floor.outputUsdPerToken, price.outputUsdPerToken);
    }
    return floor;
  }
  return null;
}

export function haiku55Pricing(): ModelPricing {
  return {
    inputUsdPerToken: 0.10 / 1_000_000,
    outputUsdPerToken: 0.50 / 1_000_000,
    longRequest: {
      tokenThreshold: 100_000,
      inputUsdPerToken: 0.50 / 1_000_000,
      outputUsdPerToken: 2.50 / 1_000_000,
    },
  };
}

const PRICING_CACHE_MS = 15 * 60 * 1000;
let pricingCache:
  { expiresAt: number; models: Map<string, ModelPricing> } | undefined;
let pricingPromise: Promise<Map<string, ModelPricing>> | undefined;

export function resetGatewayPricingCacheForTests() {
  pricingCache = undefined;
  pricingPromise = undefined;
}

async function loadGatewayPricing(): Promise<Map<string, ModelPricing>> {
  if (pricingCache && pricingCache.expiresAt > Date.now()) {
    return pricingCache.models;
  }
  if (pricingPromise) return pricingPromise;

  pricingPromise = (async () => {
    const response = await fetch(`${GATEWAY_BASE_URL}/models`, {
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`AI Gateway model pricing returned ${response.status}`);
    }
    const payload = (await response.json()) as { data?: unknown };
    const models = gatewayPricingFromPayload(payload);
    pricingCache = { expiresAt: Date.now() + PRICING_CACHE_MS, models };
    return models;
  })();

  try {
    return await pricingPromise;
  } finally {
    pricingPromise = undefined;
  }
}

export async function modelPricing(modelSlug: string): Promise<ModelPricing> {
  if (isHaiku55Model(modelSlug)) return haiku55Pricing();
  const models = await loadGatewayPricing();
  for (const slug of gatewayPricingLookupSlugs(modelSlug)) {
    const pricing = models.get(slug);
    if (pricing) return pricing;
  }
  const floor = tierFloorPricing(modelSlug, models);
  if (floor) return floor;
  throw new Error(`AI Gateway pricing is unavailable for ${modelSlug}`);
}

export type ResyncToGatewayArgs = {
  committedKey: string;
  gatewayApiKey?: string;
  journalStartedKey: string;
  lane: AllowanceLane;
  legacyPendingKey: string;
  lockKey: string;
  month: ReturnType<typeof aiAllowancePeriod>;
  recentSettledKey: string;
  redis: Awaited<ReturnType<typeof getRedis>>;
  teamId: TeamId | string;
};

export type ReconcileLegacyArgs = {
  completedKey: string;
  gatewayApiKey: string;
  initializedKey: string;
  legacySystemObservedKey: string;
  lockKey: string;
  month: ReturnType<typeof aiAllowancePeriod>;
  pendingKey: string;
  redis: Awaited<ReturnType<typeof getRedis>>;
  systemCommittedKey: string;
  teamId: TeamId | string;
  visibleCommittedKey: string;
  signal?: AbortSignal;
};

export type DailyOutputBoundArgs = {
  dailyUsd: number;
  gatewayApiKey?: string;
  fundingSource?: AllowanceDriftContext["fundingSource"];
  maxOutputTokens?: number;
  pricing: ModelPricing;
  prompt: unknown;
  teamId: TeamId | string;
  billed: boolean;
  call: BilledCall;
};

export type SharedReservationArgs = {
  allowanceUsd: number;
  gatewayApiKey?: string;
  fundingSource?: AllowanceDriftContext["fundingSource"];
  lane: AllowanceLane;
  freeAutomatic?: boolean;
  languageModelParams?: { maxOutputTokens?: number };
  maxOutputTokens?: number;
  modelSlug: string;
  prompt: unknown;
  teamId: TeamId | string;
  userId: UserId | number | null;
  resolvePolicy?: (teamId: TeamId | string) => Promise<TeamAllowancePolicy>;
};

export type SharedAllowanceMiddlewareArgs = {
  allowanceUsd: number;
  gatewayApiKey?: string;
  fundingSource?: AllowanceDriftContext["fundingSource"];
  modelSlug: string;
  resolvePolicy?: (teamId: TeamId | string) => Promise<TeamAllowancePolicy>;
  freeAutomaticLimits?: (teamId: TeamId | string) => Promise<boolean>;
  isDirectAnthropic?: () => boolean;
};

export type ImageAllowanceMiddlewareArgs = {
  allowanceUsd: number;
  gatewayApiKey: string;
  fundingSource?: AllowanceDriftContext["fundingSource"];
  modelSlug: string;
  resolvePolicy?: (teamId: TeamId | string) => Promise<TeamAllowancePolicy>;
};

export type PlanReservationArgs = {
  teamId?: TeamId | string;
  policy: TeamAllowancePolicy;
  gatewayApiKey?: string;
  fundingSource?: AllowanceDriftContext["fundingSource"];
  amountUsd: number;
  amountMicroUsd?: number;
  lane?: AllowanceLane;
  userId?: UserId | number | null;
  billed?: boolean;
  billedCall?: BilledCall;
  reservationId?: string;
  holdUntilMs?: number;
};
