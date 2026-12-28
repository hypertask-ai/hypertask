import type { TeamId, UserId } from "@/lib/ids";
import { APICallError, type LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createGateway, wrapLanguageModel, type ImageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import prisma from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import { reportError } from "@/lib/errors/reportError";
import type { StorePlanKind } from "@/lib/planFromStripePriceId";
import type { TAiProviderKey, TByokProviderKey } from "@/lib/aiProviders";
import type { CustomEndpointConfig } from "@/lib/ai/customEndpoint";
import { BASETEN_MODEL_SLUGS, getAiProviderInfo } from "@/lib/aiProviders";
import { fetchGoogleDirect } from "./modelProviderGoogleCredit";
import { anthropicPromptRepairMiddleware } from "./anthropicPromptRepair";
import { providerErrorDetails } from "./providerErrorDetails";
import {
  anthropicMonthlyCreditLimitUsd,
  formatUsd, hypertaskGatewayFundingSourceForPlan, incidentTitle, isPaidVercelGatewayFallbackAllowed,
  isPlatformAnthropicCredential, isVercelAiGatewayKey, platformAnthropicApiKey, utcDayKey,
  utcMonthBounds, utcMonthKey,
  type AiFundingIncidentCause, type AiPayer, type AiProviderErrorClass, type AnthropicFallbackReason,
  type PlatformAnthropicCredential,
} from "./aiFundingHelpers";

export * from "./aiFundingHelpers";
export * from "./providerErrorDetails";

export const PLATFORM_ANTHROPIC_USAGE_PROVIDER = "platform:anthropic";

const MICRO_USD_PER_USD = 1_000_000;
const SPEND_CACHE_TTL_MS = 15_000;
const DAY_SECONDS = 24 * 60 * 60;
const MONTH_TTL_SECONDS = 40 * DAY_SECONDS;
export const ANTHROPIC_CREDIT_EXHAUSTED_COOLDOWN_SECONDS = 15 * 60;
const ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY = "ai-funding:anthropic-credit-exhausted-until";

export type AiFundingRoute =
  | "customer-forced"
  | "customer-byok"
  | "customer-gateway"
  | "hypertask-anthropic"
  | "hypertask-gateway";

export type GatewayFundingSource = "customer" | "managed" | "shared";

export type BasetenCredential = {
  kind: "baseten";
  apiKey: string;
  modelKey: keyof typeof BASETEN_MODEL_SLUGS;
};

export type AiModelCredential =
  | string
  | CustomEndpointConfig
  | BasetenCredential
  | PlatformAnthropicCredential;

export type AnthropicMonthlyCreditState = {
  month: string;
  limitUsd: number;
  spentUsd: number;
  remainingUsd: number;
  configured: boolean;
  available: boolean;
  fallbackReason: AnthropicFallbackReason | null;
};

export type AiFundingPolicyRow = {
  id: string;
  plan: StorePlanKind | "comped";
  customerKey: "forced" | "direct-or-gateway" | "none";
  anthropicCredit: "available" | "unavailable" | "any";
  payer: AiPayer;
  route: AiFundingRoute;
  fallbackRoute: AiFundingRoute | null;
  gatewayFundingSource: GatewayFundingSource | null;
  autoClaudeOnly: boolean;
};

export const AI_FUNDING_TABLE: readonly AiFundingPolicyRow[] = [
  {
    id: "forced-key",
    plan: "Pro",
    customerKey: "forced",
    anthropicCredit: "any",
    payer: "customer",
    route: "customer-forced",
    fallbackRoute: null,
    gatewayFundingSource: "customer",
    autoClaudeOnly: false,
  },
  {
    id: "byok-customer-key",
    plan: "BYOK",
    customerKey: "direct-or-gateway",
    anthropicCredit: "any",
    payer: "customer",
    route: "customer-byok",
    fallbackRoute: null,
    gatewayFundingSource: "customer",
    autoClaudeOnly: false,
  },
  {
    id: "byok-included-anthropic",
    plan: "BYOK",
    customerKey: "none",
    anthropicCredit: "available",
    payer: "hypertask",
    route: "hypertask-anthropic",
    fallbackRoute: "hypertask-gateway",
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
  {
    id: "byok-included-gateway",
    plan: "BYOK",
    customerKey: "none",
    anthropicCredit: "unavailable",
    payer: "hypertask",
    route: "hypertask-gateway",
    fallbackRoute: null,
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
  {
    id: "free-anthropic",
    plan: "Free",
    customerKey: "none",
    anthropicCredit: "available",
    payer: "hypertask",
    route: "hypertask-anthropic",
    fallbackRoute: "hypertask-gateway",
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
  {
    id: "free-gateway",
    plan: "Free",
    customerKey: "none",
    anthropicCredit: "unavailable",
    payer: "hypertask",
    route: "hypertask-gateway",
    fallbackRoute: null,
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
  {
    id: "pro-customer-key",
    plan: "Pro",
    customerKey: "direct-or-gateway",
    anthropicCredit: "any",
    payer: "customer",
    route: "customer-byok",
    fallbackRoute: null,
    gatewayFundingSource: "customer",
    autoClaudeOnly: false,
  },
  {
    id: "pro-anthropic",
    plan: "Pro",
    customerKey: "none",
    anthropicCredit: "available",
    payer: "hypertask",
    route: "hypertask-anthropic",
    fallbackRoute: "hypertask-gateway",
    gatewayFundingSource: "managed",
    autoClaudeOnly: true,
  },
  {
    id: "pro-gateway",
    plan: "Pro",
    customerKey: "none",
    anthropicCredit: "unavailable",
    payer: "hypertask",
    route: "hypertask-gateway",
    fallbackRoute: null,
    gatewayFundingSource: "managed",
    autoClaudeOnly: true,
  },
  {
    id: "ai-customer-key",
    plan: "AI",
    customerKey: "direct-or-gateway",
    anthropicCredit: "any",
    payer: "customer",
    route: "customer-byok",
    fallbackRoute: null,
    gatewayFundingSource: "customer",
    autoClaudeOnly: false,
  },
  {
    id: "ai-anthropic",
    plan: "AI",
    customerKey: "none",
    anthropicCredit: "available",
    payer: "hypertask",
    route: "hypertask-anthropic",
    fallbackRoute: "hypertask-gateway",
    gatewayFundingSource: "managed",
    autoClaudeOnly: true,
  },
  {
    id: "ai-gateway",
    plan: "AI",
    customerKey: "none",
    anthropicCredit: "unavailable",
    payer: "hypertask",
    route: "hypertask-gateway",
    fallbackRoute: null,
    gatewayFundingSource: "managed",
    autoClaudeOnly: true,
  },
  {
    id: "comped-anthropic",
    plan: "comped",
    customerKey: "none",
    anthropicCredit: "available",
    payer: "hypertask",
    route: "hypertask-anthropic",
    fallbackRoute: "hypertask-gateway",
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
  {
    id: "comped-gateway",
    plan: "comped",
    customerKey: "none",
    anthropicCredit: "unavailable",
    payer: "hypertask",
    route: "hypertask-gateway",
    fallbackRoute: null,
    gatewayFundingSource: "shared",
    autoClaudeOnly: true,
  },
];

export type AiFundingDecision = {
  plan: StorePlanKind;
  payer: AiPayer;
  route: AiFundingRoute;
  credential: AiModelCredential | undefined;
  fallbackGatewayCredential?: string;
  gatewayFundingSource?: GatewayFundingSource;
  anthropicCredit: AnthropicMonthlyCreditState;
  forcedProvider?: TByokProviderKey | null;
  directProvider?: TAiProviderKey;
};

export function isBasetenCredential(
  credential: unknown,
): credential is BasetenCredential {
  return (
    credential !== null &&
    typeof credential === "object" &&
    "kind" in credential &&
    (credential as { kind?: unknown }).kind === "baseten"
  );
}

export function createFundingGatewayClient(options: { apiKey: string }) {
  return createGateway({ apiKey: options.apiKey });
}

function safeProviderError(error: unknown): Error {
  const { errorClass: message, statusCode, providerErrorType } = providerErrorDetails(error);
  const normalized = APICallError.isInstance(error)
    ? new APICallError({
      message,
      url: "https://ai-provider.invalid",
      requestBodyValues: {},
      statusCode: statusCode ?? undefined,
      isRetryable: error.isRetryable === true,
    })
    : new Error(message);
  Object.assign(normalized, { providerErrorType, ...(statusCode !== null ? { statusCode } : {}) });
  if (error instanceof Error && error.name === "AbortError") normalized.name = "AbortError";
  return normalized;
}

const providerErrorBoundary: LanguageModelMiddleware = {
  specificationVersion: "v4",
  wrapGenerate: async ({ doGenerate }) => {
    try {
      return await doGenerate();
    } catch (error) {
      throw safeProviderError(error);
    }
  },
  wrapStream: async ({ doStream }) => {
    try {
      const result = await doStream();
      const reader = result.stream.getReader();
      return {
        ...result,
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          async pull(controller) {
            try {
              const item = await reader.read();
              if (item.done) {
                controller.close();
                return;
              }
              controller.enqueue(item.value.type === "error"
                ? { type: "error", error: safeProviderError(item.value.error) }
                : item.value);
            } catch (error) {
              controller.error(safeProviderError(error));
            }
          },
          async cancel() {
            try {
              await reader.cancel();
            } catch (error) {
              throw safeProviderError(error);
            }
          },
        }),
      };
    } catch (error) {
      throw safeProviderError(error);
    }
  },
};

export function createFundingGatewayLanguageModel(
  modelSlug: string,
  gatewayApiKey: string,
): LanguageModel {
  return wrapLanguageModel({
    model: createGateway({ apiKey: gatewayApiKey })(modelSlug),
    middleware: providerErrorBoundary,
  });
}

export function createFundingGatewayImageModel(
  modelSlug: string,
  gatewayApiKey: string,
): ImageModel {
  return createGateway({ apiKey: gatewayApiKey }).imageModel(modelSlug);
}

export function createFundingAnthropicLanguageModel(
  modelId: string,
  apiKey: string,
): LanguageModel {
  return wrapLanguageModel({
    model: createAnthropic({ apiKey })(modelId),
    middleware: [providerErrorBoundary, anthropicPromptRepairMiddleware],
  });
}

export function createFundingOpenAiLanguageModel(
  modelId: string,
  options: {
    apiKey: string;
    baseURL?: string;
    fetch?: typeof fetch;
    useChat?: boolean;
  },
): LanguageModel {
  const client = createOpenAI({
    apiKey: options.apiKey,
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return options.useChat ? client.chat(modelId) : client(modelId);
}

export function createFundingGoogleLanguageModel(modelId: string, apiKey: string): LanguageModel {
  return wrapLanguageModel({
    model: createFundingOpenAiLanguageModel(modelId, {
      apiKey,
      baseURL: getAiProviderInfo("google")?.openAiCompatibleBaseUrl,
      fetch: fetchGoogleDirect,
      useChat: true,
    }) as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: providerErrorBoundary,
  });
}

export function createFundingOpenRouterLanguageModel(
  modelId: string,
  apiKey: string,
): LanguageModel {
  return createOpenRouter({ apiKey })(modelId);
}

export function createAnthropicWebSearchTool(apiKey?: string) {
  return createAnthropic({ apiKey: apiKey ?? "" }).tools.webSearch_20250305({
    maxUses: 5,
  });
}

export function createOpenAiWebSearchTool(apiKey?: string) {
  return createOpenAI({ apiKey: apiKey ?? "" }).tools.webSearch();
}

let spendCache:
  | { month: string; spentUsd: number; expiresAt: number }
  | undefined;
const localSpendDeltaUsd = new Map<string, number>();
const reportedIncidentKeys = new Set<string>();
const creditExhaustedUntil = new Map<string, number>();

export function resetAiFundingStateForTests() {
  spendCache = undefined;
  localSpendDeltaUsd.clear();
  reportedIncidentKeys.clear();
  creditExhaustedUntil.clear();
}

function anthropicSpendRedisKey(month: string) {
  return `ai-funding:anthropic-spend-micro-usd:${month}`;
}

function incidentDedupeRedisKey(cause: AiFundingIncidentCause, day: string) {
  return `ai-funding:incident:${cause}:${day}`;
}

async function readAnthropicSpendFromUsageTable(month: string): Promise<number | null> {
  try {
    if (typeof prisma?.aiUsage?.aggregate !== "function") return null;
    const { start, end } = utcMonthBounds(month);
    const result = await prisma.aiUsage.aggregate({
      where: {
        provider: PLATFORM_ANTHROPIC_USAGE_PROVIDER,
        createdAt: { gte: start, lt: end },
      },
      _sum: { costUsd: true },
    });
    const sum = result?._sum?.costUsd;
    return typeof sum === "number" && Number.isFinite(sum) && sum >= 0 ? sum : 0;
  } catch (error) {
    console.warn("[ai-funding] usage table spend read failed", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

async function readAnthropicSpendFromRedis(month: string): Promise<number | null> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(anthropicSpendRedisKey(month));
    if (raw == null) return null;
    const micro = Number(raw);
    return Number.isFinite(micro) && micro >= 0 ? micro / MICRO_USD_PER_USD : null;
  } catch (error) {
    console.warn("[ai-funding] Redis spend read failed", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

export async function getAnthropicMonthlySpendUsd(now = new Date()): Promise<number> {
  const month = utcMonthKey(now);
  if (spendCache && spendCache.month === month && spendCache.expiresAt > now.getTime()) {
    return Math.max(spendCache.spentUsd, localSpendDeltaUsd.get(month) ?? 0);
  }
  const [dbSpend, redisSpend] = await Promise.all([
    readAnthropicSpendFromUsageTable(month),
    readAnthropicSpendFromRedis(month),
  ]);
  const localSpend = localSpendDeltaUsd.get(month) ?? 0;
  const spentUsd = Math.max(dbSpend ?? 0, redisSpend ?? 0, localSpend);
  if (dbSpend !== null && redisSpend === null && dbSpend > 0) {
    try {
      const redis = await getRedis();
      const micro = Math.ceil(dbSpend * MICRO_USD_PER_USD);
      await redis.set(anthropicSpendRedisKey(month), String(micro), "EX", MONTH_TTL_SECONDS, "NX");
    } catch (error) {
      console.warn("[ai-funding] Redis spend seed failed", { errorName: error instanceof Error ? error.name : "unknown" });
    }
  }
  spendCache = {
    month,
    spentUsd,
    expiresAt: now.getTime() + SPEND_CACHE_TTL_MS,
  };
  return spentUsd;
}

export async function recordAnthropicMonthlySpend(
  costUsd: number | null | undefined,
  now = new Date(),
): Promise<void> {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd <= 0) return;
  const month = utcMonthKey(now);
  const nextLocal = (localSpendDeltaUsd.get(month) ?? 0) + costUsd;
  localSpendDeltaUsd.set(month, nextLocal);
  if (spendCache && spendCache.month === month) {
    spendCache = {
      ...spendCache,
      spentUsd: Math.max(spendCache.spentUsd + costUsd, nextLocal),
    };
  }
  try {
    const redis = await getRedis();
    const key = anthropicSpendRedisKey(month);
    const micro = Math.ceil(costUsd * MICRO_USD_PER_USD);
    await redis.incrby(key, micro);
    await redis.expire(key, MONTH_TTL_SECONDS);
  } catch (error) {
    console.warn("[ai-funding] Redis spend write failed", { errorName: error instanceof Error ? error.name : "unknown" });
  }
}

export async function recordAnthropicCreditExhausted(now = new Date()): Promise<void> {
  const until = now.getTime() + ANTHROPIC_CREDIT_EXHAUSTED_COOLDOWN_SECONDS * 1000;
  creditExhaustedUntil.set(ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY, until);
  try {
    const redis = await getRedis();
    await redis.set(
      ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY,
      String(until),
      "EX",
      ANTHROPIC_CREDIT_EXHAUSTED_COOLDOWN_SECONDS,
    );
  } catch (error) {
    console.warn("[ai-funding] credit cooldown write failed", { errorName: error instanceof Error ? error.name : "unknown" });
  }
}

async function isAnthropicCreditExhaustedCooldownActive(now: Date): Promise<boolean> {
  const memoryUntil = creditExhaustedUntil.get(ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY);
  if (memoryUntil !== undefined && memoryUntil > now.getTime()) return true;
  try {
    const redis = await getRedis();
    const raw = await redis.get(ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY);
    const until = raw == null ? 0 : Number(raw);
    if (Number.isFinite(until) && until > now.getTime()) {
      creditExhaustedUntil.set(ANTHROPIC_CREDIT_EXHAUSTED_REDIS_KEY, until);
      return true;
    }
  } catch (error) {
    console.warn("[ai-funding] credit cooldown read failed", { errorName: error instanceof Error ? error.name : "unknown" });
  }
  return false;
}

export async function getAnthropicMonthlyCreditState(
  now = new Date(),
): Promise<AnthropicMonthlyCreditState> {
  const month = utcMonthKey(now);
  const limitUsd = anthropicMonthlyCreditLimitUsd();
  const configured = Boolean(platformAnthropicApiKey());
  const spentUsd = await getAnthropicMonthlySpendUsd(now);
  const remainingUsd = Math.max(0, limitUsd - spentUsd);
  if (!configured) {
    return {
      month,
      limitUsd,
      spentUsd,
      remainingUsd,
      configured: false,
      available: false,
      fallbackReason: "anthropic_key_missing",
    };
  }
  if (await isAnthropicCreditExhaustedCooldownActive(now)) {
    return {
      month,
      limitUsd,
      spentUsd,
      remainingUsd,
      configured: true,
      available: false,
      fallbackReason: "anthropic_credit_exhausted",
    };
  }
  return {
    month,
    limitUsd,
    spentUsd,
    remainingUsd,
    configured: true,
    available: true,
    fallbackReason: null,
  };
}

async function claimDailyIncidentSlot(
  cause: AiFundingIncidentCause,
  day: string,
): Promise<boolean> {
  const memoryKey = `${cause}:${day}`;
  if (reportedIncidentKeys.has(memoryKey)) return false;
  try {
    const redis = await getRedis();
    const claimed = await redis.set(
      incidentDedupeRedisKey(cause, day),
      "1",
      "EX",
      DAY_SECONDS,
      "NX",
    );
    if (!claimed) {
      reportedIncidentKeys.add(memoryKey);
      return false;
    }
  } catch (error) {
    console.warn("[ai-funding] incident slot claim failed", { errorName: error instanceof Error ? error.name : "unknown" });
  }
  reportedIncidentKeys.add(memoryKey);
  return true;
}

export async function reportAiFundingIncident(args: {
  cause: AiFundingIncidentCause;
  provider?: "anthropic" | "gateway" | "google";
  fundingSource?: GatewayFundingSource | "platform";
  errorClass?: AiProviderErrorClass;
  teamId?: TeamId | string | null;
  feature?: string | null;
  anthropicCredit?: AnthropicMonthlyCreditState;
  now?: Date;
}): Promise<boolean> {
  const now = args.now ?? new Date();
  const day = utcDayKey(now);
  const fundingSource = args.fundingSource === "managed" ? "managed"
    : args.fundingSource === "shared" ? "shared"
    : args.fundingSource === "customer" ? "customer"
    : "platform";
  const provider = args.provider ?? "anthropic";
  const claimed = await claimDailyIncidentSlot(args.cause, day);
  if (!claimed) return false;

  const credit = args.anthropicCredit ?? (await getAnthropicMonthlyCreditState(now));
  const message =
    `${incidentTitle(args.cause)}${args.errorClass ? ` (${args.errorClass})` : ""}. ` +
    `Month ${credit.month} Anthropic spend: ${formatUsd(credit.spentUsd)} / ${formatUsd(credit.limitUsd)} ` +
    `(remaining ${formatUsd(credit.remainingUsd)}).`;

  await reportError({
    title: incidentTitle(args.cause),
    message,
    source: "server",
    url: "/api/ai",
    urgent: true,
    dedupeSeconds: DAY_SECONDS,
    fingerprintKey: `ai-funding:${fundingSource}:${provider}:${args.cause}:${day}`,
    extra: {
      cause: args.cause,
      errorClass: args.errorClass ?? null,
      fundingSource,
      month: credit.month,
      anthropicSpentUsd: Number(credit.spentUsd.toFixed(6)),
      anthropicLimitUsd: credit.limitUsd,
      anthropicRemainingUsd: Number(credit.remainingUsd.toFixed(6)),
      anthropicConfigured: credit.configured,
      teamId: args.teamId ?? null,
      feature: args.feature ?? null,
    },
  }).catch((error: unknown) => {
    console.warn("[ai-funding] incident report failed", { errorName: error instanceof Error ? error.name : "unknown" });
  });
  return true;
}

export async function fundedBatchAllowed(args: {
  gatewayApiKey?: string;
  fundingSource?: GatewayFundingSource;
  teamId?: TeamId | string | null;
  userId?: UserId | number | null;
  now?: Date;
}): Promise<boolean> {
  if (!args.gatewayApiKey || args.fundingSource === "customer") return true;
  if (!isPaidVercelGatewayFallbackAllowed()) return false;
  const resolved = await resolveHypertaskAnthropicCredential({
    fallbackGatewayApiKey: args.gatewayApiKey,
    gatewayFundingSource: args.fundingSource,
    teamId: args.teamId,
    userId: args.userId,
    now: args.now,
  });
  return resolved.route !== "hypertask-anthropic";
}

export async function resolveHypertaskAnthropicCredential(args: {
  fallbackGatewayApiKey?: string;
  gatewayFundingSource?: "managed" | "shared";
  modelId?: string;
  teamId?: TeamId | string | null;
  userId?: UserId | number | null;
  feature?: string | null;
  now?: Date;
}): Promise<{
  route: "hypertask-anthropic" | "hypertask-gateway";
  credential: PlatformAnthropicCredential | string | undefined;
  anthropicCredit: AnthropicMonthlyCreditState;
}> {
  const now = args.now ?? new Date();
  const anthropicCredit = await getAnthropicMonthlyCreditState(now);
  const anthropicKey = platformAnthropicApiKey();

  if (anthropicCredit.available && anthropicKey) {
    return {
      route: "hypertask-anthropic",
      credential: {
        kind: "platform-anthropic",
        apiKey: anthropicKey,
        fallbackGatewayApiKey: args.fallbackGatewayApiKey,
        gatewayFundingSource: args.gatewayFundingSource,
        anthropicSpentUsd: anthropicCredit.spentUsd,
        anthropicLimitUsd: anthropicCredit.limitUsd,
        month: anthropicCredit.month,
      },
      anthropicCredit,
    };
  }

  if (args.fallbackGatewayApiKey && anthropicCredit.fallbackReason) {
    await reportAiFundingIncident({
      cause: anthropicCredit.fallbackReason,
      provider: "anthropic",
      fundingSource: args.gatewayFundingSource ?? "platform",
      teamId: args.teamId,
      feature: args.feature,
      anthropicCredit,
      now,
    });
  }

  return {
    route: "hypertask-gateway",
    credential: args.fallbackGatewayApiKey,
    anthropicCredit,
  };
}

export function resolveAiFundingTableDecision(args: {
  plan: StorePlanKind;
  isComped?: boolean;
  forcedKey?: { provider: TByokProviderKey; apiKey: string } | null;
  customerKey?: AiModelCredential;
  isCustomerGateway?: boolean;
  hypertaskGatewayKey?: string;
  hypertaskGatewaySource?: "managed" | "shared";
  isAnthropicModel: boolean;
  anthropicCredit: AnthropicMonthlyCreditState;
  anthropicApiKey?: string;
}): AiFundingDecision {
  if (args.forcedKey) {
    return {
      plan: args.plan,
      payer: "customer",
      route: "customer-forced",
      credential: args.forcedKey.apiKey,
      gatewayFundingSource: isVercelAiGatewayKey(args.forcedKey.apiKey)
        ? "customer"
        : undefined,
      anthropicCredit: args.anthropicCredit,
      forcedProvider: args.forcedKey.provider,
    };
  }

  if (args.plan !== "Free" && args.customerKey) {
    return {
      plan: args.plan,
      payer: "customer",
      route: args.isCustomerGateway ? "customer-gateway" : "customer-byok",
      credential: args.customerKey,
      gatewayFundingSource: args.isCustomerGateway ? "customer" : undefined,
      anthropicCredit: args.anthropicCredit,
    };
  }

  if (args.isAnthropicModel && args.anthropicCredit.available && args.anthropicApiKey) {
    const gatewayFundingSource = hypertaskGatewayFundingSourceForPlan(
      args.plan,
      args.hypertaskGatewaySource,
    );
    return {
      plan: args.plan,
      payer: "hypertask",
      route: "hypertask-anthropic",
      credential: {
        kind: "platform-anthropic",
        apiKey: args.anthropicApiKey,
        fallbackGatewayApiKey: args.hypertaskGatewayKey,
        gatewayFundingSource,
        anthropicSpentUsd: args.anthropicCredit.spentUsd,
        anthropicLimitUsd: args.anthropicCredit.limitUsd,
        month: args.anthropicCredit.month,
      },
      fallbackGatewayCredential: args.hypertaskGatewayKey,
      gatewayFundingSource,
      anthropicCredit: args.anthropicCredit,
    };
  }

  return {
    plan: args.plan,
    payer: "hypertask",
    route: "hypertask-gateway",
    credential: args.hypertaskGatewayKey,
    fallbackGatewayCredential: args.hypertaskGatewayKey,
    gatewayFundingSource: args.hypertaskGatewaySource,
    anthropicCredit: args.anthropicCredit,
  };
}
