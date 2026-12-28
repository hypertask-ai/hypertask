import { classifySafeProviderError, extractHttpStatusCode, type AiProviderErrorClass } from "./aiFundingHelpers";

const PROVIDER_ERROR_TYPES = [
  "context_length_exceeded",
  "invalid_request_error",
  "rate_limit_error",
  "overloaded_error",
  "authentication_error",
  "permission_error",
  "billing_error",
  "not_found_error",
  "request_too_large",
  "timeout_error",
  "api_error",
] as const;

export type ProviderErrorType = (typeof PROVIDER_ERROR_TYPES)[number] | "unknown";

const PROVIDER_ERROR_REASON_PATTERNS = [
  ["credit_balance_low", /credit balance is too low|insufficient (?:credits?|funds|balance)/i],
  ["prompt_too_long", /prompt is too long|exceeds? (?:the )?(?:model'?s )?(?:maximum )?context (?:limit|length|window)|maximum context length|request exceeds the maximum (?:allowed )?(?:size|number of bytes)/i],
  ["invalid_json_or_utf8", /not valid json|invalid json(?! schema)|(?:invalid|not valid) utf-?8|surrogate/i],
  ["empty_content_block", /content blocks? must (?:be non-empty|contain non-whitespace)|must have non-empty content|empty text blocks?|content (?:cannot|must not) be empty/i],
  ["cache_control_limit", /blocks with cache_control|cache_control.{0,80}(?:maximum|limit|ttl)/i],
  ["thinking_block_invalid", /invalid `?signature`?|thinking\.signature|expected `?(?:redacted_)?thinking`?|`?thinking`? blocks?.{0,120}(?:cannot be modified|must|invalid)/i],
  ["tool_use_result_mismatch", /`?tool_use`? ids?\b.{0,80}(?:without|unique|not found)|unexpected `?tool_use_id`?|each `?tool_use`? (?:block )?must have|`?tool_result`? blocks?.{0,80}corresponding|tool_call_ids? did not have/i],
  ["invalid_media", /could not process (?:image|pdf|document)|image (?:exceeds|dimensions)|pdf (?:specified )?(?:was |is )?not valid|unable to download|media_type|unsupported (?:image|media|document)/i],
  ["tool_schema_invalid", /input_schema|json schema is invalid|tool names? must be unique|\btools\.\d+\./i],
  ["unsupported_parameter", /extra inputs are not permitted|not supported|does not support|unsupported (?:parameter|value)|is deprecated for this model|maximum allowed number of output tokens/i],
] as const;

export type ProviderErrorReason = (typeof PROVIDER_ERROR_REASON_PATTERNS)[number][0] | "unknown";

const REASON_BY_TYPE: Partial<Record<ProviderErrorType, ProviderErrorReason>> = {
  context_length_exceeded: "prompt_too_long",
  request_too_large: "prompt_too_long",
};

const PROVIDER_ERROR_PATH = /\b(?:messages|tools|system)\.\d+(?:\.(?:content|type|text|name|description|custom|input|input_schema|source|data|media_type|cache_control|thinking|redacted_thinking|signature|tool_use|tool_result|tool_use_id|image|document|role)(?:\.\d+)?){0,4}\b/;
const PROVIDER_ERROR_TEXT_LIMIT = 2000;

export type ProviderErrorDetails = {
  errorClass: AiProviderErrorClass;
  statusCode: number | null;
  providerErrorType: ProviderErrorType;
  providerErrorReason: ProviderErrorReason;
  providerErrorPath?: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

function parsedBody(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

function allowlistedType(...candidates: unknown[]): ProviderErrorType | undefined {
  return PROVIDER_ERROR_TYPES.find((type) => candidates.includes(type));
}

function errorChain(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  let current = asRecord(error);
  while (chain.length < 5 && current && !chain.includes(current)) {
    chain.push(current);
    current = asRecord(current.lastError ?? current.cause);
  }
  return chain;
}

function errorPayloads(record: Record<string, unknown>) {
  return [record, asRecord(record.data), parsedBody(record.responseBody)];
}

export function extractProviderErrorType(error: unknown): ProviderErrorType {
  for (const record of errorChain(error)) {
    const found = allowlistedType(
      record.providerErrorType,
      ...errorPayloads(record).flatMap((payload) => {
        const nested = asRecord(payload?.error);
        return [nested?.code, nested?.type, payload?.code, payload?.type];
      }),
    );
    if (found) return found;
  }
  return "unknown";
}

function providerErrorTexts(error: unknown): string[] {
  return errorChain(error).flatMap(errorPayloads)
    .flatMap((p) => [asRecord(p?.error)?.message, p?.message])
    .filter((t): t is string => typeof t === "string").map((t) => t.slice(0, PROVIDER_ERROR_TEXT_LIMIT));
}

export function extractProviderErrorReason(error: unknown): ProviderErrorReason {
  const attached = errorChain(error).map((r) => r.providerErrorReason);
  const texts = providerErrorTexts(error);
  const known = PROVIDER_ERROR_REASON_PATTERNS.find(([reason]) => attached.includes(reason))
    ?? PROVIDER_ERROR_REASON_PATTERNS.find(([, pattern]) => texts.some((text) => pattern.test(text)));
  return known?.[0] ?? REASON_BY_TYPE[extractProviderErrorType(error)] ?? "unknown";
}

export function extractProviderErrorPath(error: unknown): string | undefined {
  const attached = errorChain(error).map((r) => r.providerErrorPath).filter((p): p is string => typeof p === "string");
  for (const text of [...attached, ...providerErrorTexts(error)]) {
    const path = PROVIDER_ERROR_PATH.exec(text)?.[0];
    if (path) return path;
  }
  return undefined;
}

export function providerErrorDetails(error: unknown): ProviderErrorDetails {
  const providerErrorPath = extractProviderErrorPath(error);
  return {
    errorClass: classifySafeProviderError(error),
    statusCode: extractHttpStatusCode(error),
    providerErrorType: extractProviderErrorType(error),
    providerErrorReason: extractProviderErrorReason(error),
    ...(providerErrorPath ? { providerErrorPath } : {}),
  };
}

export function withProviderErrorDetails(message: string, details: ProviderErrorDetails): string {
  const parts: string[] = [details.errorClass];
  if (details.statusCode !== null) parts.push(`status=${details.statusCode}`);
  if (details.providerErrorType !== "unknown") parts.push(`type=${details.providerErrorType}`);
  if (details.providerErrorReason && details.providerErrorReason !== "unknown") parts.push(`reason=${details.providerErrorReason}`);
  return `${message} (${parts.join(", ")})`;
}
