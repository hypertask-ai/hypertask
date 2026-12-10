import type { StorePlanKind } from "@/lib/planFromStripePriceId";
import type { TAiModelOption } from "@/lib/aiModelOptions";
import type { TByokProviderKey } from "@/lib/aiProviders";

export type AiPayer = "customer" | "hypertask";

export type AnthropicFallbackReason =
  | "anthropic_credit_exhausted"
  | "anthropic_key_missing"
  | "anthropic_error";

export type GatewayFailureReason =
  | "gateway_credit_exhausted"
  | "gateway_refusal"
  | "gateway_error";

export type AiFundingIncidentCause = AnthropicFallbackReason | GatewayFailureReason | "token_pass_unavailable";

export function utcMonthKey(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function utcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function isAnthropicModelId(modelId: string | null | undefined): boolean {
  const normalized = (modelId ?? "").trim().toLowerCase();
  return (
    normalized.startsWith("claude-") ||
    normalized.startsWith("anthropic/claude-")
  );
}

export function toDirectAnthropicModelId(
  modelId: string,
  modelOption?: TAiModelOption,
): string {
  if (modelOption?.directModel) return modelOption.directModel;
  const bare = modelId.trim().replace(/^anthropic\//i, "");
  return bare.replace(/^(claude-(?:haiku|sonnet|opus)-\d+)\.(\d+)/i, "$1-$2");
}

export function toGatewayAnthropicModelSlug(
  modelId: string,
  modelOption?: TAiModelOption,
): string {
  const raw = (modelOption?.model ?? modelId).trim();
  const bare = raw.replace(/^anthropic\//i, "");
  const dotted = bare.replace(
    /^(claude-(?:haiku|sonnet|opus)-\d+)-(\d+)$/i,
    "$1.$2",
  );
  return `anthropic/${dotted}`;
}

export function isHypertaskPaidAutoContext(input: {
  plan?: StorePlanKind | null;
  byokProviderFlags?: ReadonlyArray<{ provider?: string | null; enabled?: boolean | null }> | null;
  forcedProvider?: TByokProviderKey | null;
  payer?: AiPayer | null;
}): boolean {
  if (input.payer === "customer") return false;
  if (input.payer === "hypertask") return true;
  if (input.forcedProvider) return false;
  const hasEnabledCustomerKey = Boolean(
    input.byokProviderFlags?.some((flag) => flag.enabled && Boolean(flag.provider)),
  );
  if (input.plan !== "Free" && hasEnabledCustomerKey) return false;
  return input.plan === "Free" || input.plan === "Pro" || input.plan === "AI" || !input.plan;
}

export function extractHttpStatusCode(error: unknown): number | null {
  let current = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 5 && current && !seen.has(current); depth += 1) {
    seen.add(current);
    if (typeof current !== "object") break;
    const record = current as {
      status?: unknown;
      statusCode?: unknown;
      cause?: unknown;
      lastError?: unknown;
    };
    const status = record.statusCode ?? record.status;
    if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
      return status;
    }
    current = record.lastError ?? record.cause;
  }
  return null;
}

function errorTextForClassification(error: unknown): string {
  let current = error;
  const seen = new Set<unknown>();
  const parts: string[] = [];
  for (let depth = 0; depth < 5 && current && !seen.has(current); depth += 1) {
    seen.add(current);
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current !== "object") break;
    const record = current as { message?: unknown; cause?: unknown; lastError?: unknown };
    if (typeof record.message === "string" && record.message) {
      parts.push(record.message);
    }
    current = record.lastError ?? record.cause;
  }
  return parts.join(" ").toLowerCase();
}

export function classifyGatewayFailureCause(error: unknown): GatewayFailureReason {
  const status = extractHttpStatusCode(error);
  const text = errorTextForClassification(error);
  if (
    status === 402 ||
    /insufficient|credit|balance|quota|billing|payment required|out of funds|depleted/.test(text)
  ) {
    return "gateway_credit_exhausted";
  }
  if (
    status === 401 || status === 403 ||
    /refus|forbidden|unauthorized|blocked/.test(text) ||
    (text.includes("invalid") && text.lastIndexOf("key") > text.indexOf("invalid"))
  ) {
    return "gateway_refusal";
  }
  return "gateway_error";
}

export type AiProviderErrorClass =
  | "overloaded"
  | "rate_limited"
  | "credit_exhausted"
  | "auth_or_refusal"
  | "upstream_server_error"
  | "timeout_or_network"
  | "model_unavailable"
  | "provider_error";

export function classifySafeProviderError(error: unknown): AiProviderErrorClass {
  const statusCode = extractHttpStatusCode(error);
  const text = errorTextForClassification(error);
  let category: AiProviderErrorClass = "provider_error";
  if (statusCode === 529 || /overload/.test(text)) {
    category = "overloaded";
  } else if (statusCode === 429 || /rate.?limit|too many requests/.test(text)) {
    category = "rate_limited";
  } else if (
    statusCode === 402 ||
    /insufficient|credit|balance|quota|billing|payment required|out of funds|depleted/.test(text)
  ) {
    category = "credit_exhausted";
  } else if (
    statusCode === 401 ||
    statusCode === 403 ||
    /refus|forbidden|unauthorized|blocked/.test(text) ||
    (text.includes("invalid") && text.lastIndexOf("key") > text.indexOf("invalid"))
  ) {
    category = "auth_or_refusal";
  } else if (statusCode !== null && statusCode >= 500) {
    category = "upstream_server_error";
  } else if (/timeout|timed out|econn|enotfound|fetch failed|network/.test(text)) {
    category = "timeout_or_network";
  } else if (statusCode === 404 || /model.{0,50}(not found|not available|unavailable|does not exist|unknown)/.test(text)) {
    category = "model_unavailable";
  }
  return category;
}
