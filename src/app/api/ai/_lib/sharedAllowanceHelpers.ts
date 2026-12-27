import { INCLUDED_WITH_HYPERTASK_GATEWAY_TAG } from "@/lib/aiUsageClassification";
import { usdToMicroUsd } from "./billedAllowance";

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
