import type { StorePlanKind } from "@/lib/planFromStripePriceId";
import type { TAiModelOption } from "@/lib/aiModelOptions";
import type { TByokProviderKey } from "@/lib/aiProviders";

export const PLATFORM_ANTHROPIC_ENV_VAR = "ANTHROPIC_API_KEY";
export const PLATFORM_ANTHROPIC_CREDIT_ENV_VAR = "ANTHROPIC_MONTHLY_CREDIT_USD";
export const DEFAULT_ANTHROPIC_MONTHLY_CREDIT_USD = 200;
export const PLATFORM_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK_ENV_VAR = "HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK";

export type PlatformAnthropicCredential = {
  kind: "platform-anthropic";
  apiKey: string;
  fallbackGatewayApiKey?: string;
  gatewayFundingSource?: "managed" | "shared";
  anthropicSpentUsd: number;
  anthropicLimitUsd: number;
  month: string;
};

export type AiPayer = "customer" | "hypertask";

export type AnthropicFallbackReason =
  | "anthropic_credit_exhausted"
  | "anthropic_key_missing"
  | "anthropic_error";

export type GatewayFailureReason =
  | "gateway_credit_exhausted"
  | "gateway_refusal"
  | "gateway_error";

export type GoogleFallbackReason = "google_credit_exhausted" | "google_error";

export type AiFundingIncidentCause = AnthropicFallbackReason | GoogleFallbackReason | GatewayFailureReason | "token_pass_unavailable" | "paid_gateway_disabled";

export function isPlatformAnthropicCredential(
  credential: unknown,
): credential is PlatformAnthropicCredential {
  return (
    credential !== null &&
    typeof credential === "object" &&
    "kind" in credential &&
    (credential as { kind?: unknown }).kind === "platform-anthropic"
  );
}

export function isVercelAiGatewayKey(apiKey: unknown): apiKey is string {
  return typeof apiKey === "string" && apiKey.trim().startsWith("vck_");
}

export function hypertaskGatewayFundingSourceForPlan(
  plan: StorePlanKind | undefined,
  fundingSource?: "managed" | "shared",
): "managed" | "shared" {
  return fundingSource === "managed" || fundingSource === "shared" ? fundingSource : plan === "Pro" || plan === "AI" ? "managed" : "shared";
}

export function platformAnthropicApiKey(): string | undefined {
  return process.env[PLATFORM_ANTHROPIC_ENV_VAR]?.trim() || undefined;
}

export function isPaidVercelGatewayFallbackAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[PLATFORM_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK_ENV_VAR]?.trim().toLowerCase() === "true";
}

export function anthropicMonthlyCreditLimitUsd(): number {
  const raw = process.env[PLATFORM_ANTHROPIC_CREDIT_ENV_VAR]?.trim();
  if (!raw) return DEFAULT_ANTHROPIC_MONTHLY_CREDIT_USD;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_ANTHROPIC_MONTHLY_CREDIT_USD;
}

export function utcMonthBounds(month: string): { start: Date; end: Date } {
  const [year, monthIndex] = month.split("-").map(Number);
  return {
    start: new Date(Date.UTC(year, monthIndex - 1, 1)),
    end: new Date(Date.UTC(year, monthIndex, 1)),
  };
}

export function isCustomerPaidCredential(
  credential: unknown,
  sharedGatewayKey = process.env.AI_GATEWAY_API_KEY?.trim(),
  isManagedGatewayKey?: (key: string) => boolean,
): boolean {
  if (!credential) return false;
  if (isPlatformAnthropicCredential(credential)) return false;
  if (typeof credential === "object") return true;
  if (typeof credential !== "string") return false;
  const trimmed = credential.trim();
  if (!trimmed) return false;
  if (sharedGatewayKey && trimmed === sharedGatewayKey) return false;
  if (isManagedGatewayKey?.(trimmed)) return false;
  return true;
}

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

export function incidentTitle(cause: AiFundingIncidentCause): string {
  switch (cause) {
    case "anthropic_credit_exhausted":
      return "[URGENT] AI fell back to Vercel Gateway: monthly Anthropic credit used up";
    case "anthropic_key_missing":
      return "[URGENT] AI fell back to Vercel Gateway: ANTHROPIC_API_KEY is missing";
    case "anthropic_error":
      return "[URGENT] AI fell back to Vercel Gateway: direct Anthropic call failed";
    case "google_credit_exhausted":
      return "[URGENT] Direct Google Gemini credit used up";
    case "google_error":
      return "[URGENT] Direct Google Gemini call failed";
    case "token_pass_unavailable":
      return "[URGENT] Auto fell back to paid Vercel Gateway: Token Pass unavailable";
    case "gateway_credit_exhausted":
      return "[URGENT] Vercel AI Gateway failed: credit exhausted";
    case "gateway_refusal":
      return "[URGENT] Vercel AI Gateway failed: request refused";
    case "gateway_error":
      return "[URGENT] Vercel AI Gateway failed: provider error";
    case "paid_gateway_disabled":
      return "[URGENT] Paid Vercel Gateway call blocked: fallback disabled";
  }
}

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
