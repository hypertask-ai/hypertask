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

export type ProviderErrorDetails = {
  errorClass: AiProviderErrorClass;
  statusCode: number | null;
  providerErrorType: ProviderErrorType;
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

export function extractProviderErrorType(error: unknown): ProviderErrorType {
  const seen = new Set<unknown>();
  let current = asRecord(error);
  for (let depth = 0; depth < 5 && current && !seen.has(current); depth += 1) {
    seen.add(current);
    const found = allowlistedType(
      current.providerErrorType,
      ...[current, asRecord(current.data), parsedBody(current.responseBody)].flatMap((payload) => {
        const nested = asRecord(payload?.error);
        return [nested?.code, nested?.type, payload?.code, payload?.type];
      }),
    );
    if (found) return found;
    current = asRecord(current.lastError ?? current.cause);
  }
  return "unknown";
}

export function providerErrorDetails(error: unknown): ProviderErrorDetails {
  return {
    errorClass: classifySafeProviderError(error),
    statusCode: extractHttpStatusCode(error),
    providerErrorType: extractProviderErrorType(error),
  };
}

export function withProviderErrorDetails(message: string, details: ProviderErrorDetails): string {
  const parts: string[] = [details.errorClass];
  if (details.statusCode !== null) parts.push(`status=${details.statusCode}`);
  if (details.providerErrorType !== "unknown") parts.push(`type=${details.providerErrorType}`);
  return `${message} (${parts.join(", ")})`;
}
