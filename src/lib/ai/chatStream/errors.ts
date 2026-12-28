import { classifySafeProviderError, providerErrorDetails, withProviderErrorDetails } from "@/app/api/ai/_lib/aiFunding";
import type { TeamId, UserId } from "@/lib/ids";
import { toErrorMessage } from "@/lib/api/errorMessage";
import { z } from "zod";
import { reportError } from "@/lib/errors/reportError";
import { SseEvent } from "@/lib/ai/chatStream/types";
import { SSE_HEADERS } from "@/lib/ai/tools/constants";

export function sseFrame(event: SseEvent, data: Record<string, unknown>) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createSseErrorResponse(message: string, status?: number) {
  return new Response(
    sseFrame("error", { content: message }) +
    sseFrame("done", { status: "error" }),
    { ...(status ? { status } : {}), headers: SSE_HEADERS }
  );
}

export function errorMessage(error: unknown, quiet = false) {
  if (error instanceof Error && error.name.startsWith("Prisma")) {
    if (!quiet) console.error("[ai/chat/stream] internal error", classifySafeProviderError(error));
    return "Sorry, an error occurred while processing your request.";
  }
  return toErrorMessage(
    error,
    "Sorry, an error occurred while processing your request.",
  );
}



export function includedAllowanceError(error: unknown) {
  let current: unknown = error;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 8 && current && !visited.has(current); depth += 1) {
    visited.add(current);
    if (current instanceof Error) {
      if (current.name === "SharedAiAllowanceExceededError") {
        return current as Error & { periodKey?: string; reason?: "month" | "day" | "demo" };
      }
      const wrapped = current as Error & {
        cause?: unknown;
        lastError?: unknown;
      };
      current = wrapped.cause ?? wrapped.lastError;
      continue;
    }
    if (typeof current === "object") {
      const wrapped = current as { cause?: unknown; lastError?: unknown };
      current = wrapped.cause ?? wrapped.lastError;
      continue;
    }
    break;
  }
  return null;
}

export async function normalizeProviderAuthError(error: unknown, userId: UserId | number) {
  let current: unknown = error;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 8 && current && !visited.has(current); depth += 1) {
    visited.add(current);
    if (typeof current !== "object") break;
    const record = current as {
      url?: unknown;
      statusCode?: unknown;
      cause?: unknown;
      lastError?: unknown;
    };
    if (
      record.url === "https://api.deepseek.com/chat/completions" &&
      record.statusCode === 401
    ) {
      const enabled = await import("@/lib/flags")
        .then(() => Promise.resolve(true))
        .catch((flagsError: unknown) => {
          console.warn("[ai/chat/stream] Could not load the feature flags", flagsError instanceof Error ? flagsError.name : "unknown");
          return false;
        });
      if (!enabled) return error;
      const refusal = new Error("DeepSeek rejected your AI key. Update it in Settings > AI keys, then try again.");
      refusal.name = "AiProviderAuthenticationError";
      Object.assign(refusal, { statusCode: 401 });
      return refusal;
    }
    current = record.cause ?? record.lastError;
  }
  return error;
}

const OWN_KEY_PROVIDER_NAMES: Record<string, string> = {
  "byok:openai": "OpenAI",
  "byok:claude": "Claude",
  "byok:google": "Google",
  "byok:deepseek": "DeepSeek",
  "byok:moonshot": "Moonshot",
  "byok:zhipu": "Z.ai",
  "byok:alibaba": "Alibaba",
  "byok:openrouter": "OpenRouter",
  "byok:custom": "custom",
  "byok:baseten": "Baseten",
};

export function ownKeyProviderName(provider: string | null | undefined) {
  return provider ? OWN_KEY_PROVIDER_NAMES[provider] ?? null : null;
}

export function ownKeyRejectedMessage(provider: string | null | undefined) {
  const name = ownKeyProviderName(provider);
  if (!name) return null;
  return `Your ${name} key was rejected. Update it in Settings, AI, Bring your own key.`;
}

function providerAuthStatus(error: unknown): 401 | 403 | null {
  const pending: unknown[] = [error];
  const visited = new Set<unknown>();
  while (pending.length > 0 && visited.size < 12) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    const record = current as {
      statusCode?: unknown;
      status?: unknown;
      response?: { status?: unknown };
      cause?: unknown;
      lastError?: unknown;
      errors?: unknown;
    };
    for (const value of [record.statusCode, record.status, record.response?.status]) {
      if (value === 401 || value === 403) return value;
    }
    if (record.cause) pending.push(record.cause);
    if (record.lastError) pending.push(record.lastError);
    if (Array.isArray(record.errors)) pending.push(...record.errors);
  }
  return null;
}

export function isOwnKeyAuthFailure(provider: string | null | undefined, error: unknown) {
  return providerAuthStatus(error) !== null && ownKeyRejectedMessage(provider) !== null;
}

export function ownKeyRefusal(provider: string | null | undefined, error: unknown) {
  const name = provider ? OWN_KEY_PROVIDER_NAMES[provider] : undefined;
  const rejected = ownKeyRejectedMessage(provider);
  if (!name || !rejected) return null;
  if (providerAuthStatus(error) !== null) return { status: 403, message: rejected } as const;
  if (classifySafeProviderError(error) === "credit_exhausted") {
    return { status: 402, message: `Your ${name} key has run out of credit. Top it up, or change it in Settings, AI, Bring your own key.` } as const;
  }
  return null;
}

const PROMPT_TOO_LONG_MESSAGE = "This chat or ticket batch is too large for one AI turn. Start a new chat or ask about fewer items at once.";

export function userFacingErrorMessage(
  error: unknown,
  stage: string,
  provider?: string | null,
  quiet = false,
) {
  if (error instanceof Error && error.name === "ForcedTeamKeyError" && error.message.trim()) {
    if (!quiet) console.warn(`[ai/chat/stream] ${stage} refused: forced team key`);
    return error.message;
  }
  const allowanceError = includedAllowanceError(error);
  if (allowanceError) {
    if (!quiet) console.info(`[ai/chat/stream] ${stage} refused: included AI allowance used up`);
    return allowanceError.message;
  }
  const refusal = ownKeyRefusal(provider, error);
  if (refusal) {
    if (!quiet) console.warn(`[ai/chat/stream] ${stage} refused: own provider key ${refusal.status === 402 ? "out of credit" : "rejected"}`);
    return refusal.message;
  }
  if (error instanceof Error && error.name === "AiProviderAuthenticationError") {
    if (!quiet) console.warn(`[ai/chat/stream] ${stage} refused: DeepSeek AI key rejected`);
    return error.message;
  }
  if (!quiet) console.error(`[ai/chat/stream] ${stage} user-facing error`, classifySafeProviderError(error));
  if (providerErrorDetails(error).providerErrorReason === "prompt_too_long") return PROMPT_TOO_LONG_MESSAGE;
  return "Sorry, something went wrong while generating a response. Please try again.";
}

export function userFacingErrorDetails(error: unknown, teamId: TeamId | string | null) {
  const periodKey = includedAllowanceError(error)?.periodKey;
  if (!periodKey) return {};
  return {
    allowancePeriod: periodKey,
    ...(teamId ? { allowanceTeamId: teamId } : {}),
  };
}

export function requestErrorMessage(
  error: unknown,
  stage: "body" | "validation",
) {
  if (stage === "body" && error instanceof SyntaxError) {
    console.info("[ai/chat/stream] request-body refused: invalid JSON");
  } else if (stage === "validation" && error instanceof z.ZodError) {
    console.info("[ai/chat/stream] request-validation refused: invalid request");
  } else {
    console.error(`[ai/chat/stream] request-${stage} user-facing error`, classifySafeProviderError(error));
  }
  if (stage === "body") {
    return "Invalid request: the request body could not be read.";
  }
  if (!(error instanceof z.ZodError) || error.issues.length === 0) {
    return "Invalid request.";
  }

  const fieldIssues = error.issues.flatMap((issue) => {
    const field = issue.path
      .filter((part): part is string => typeof part === "string")
      .map((part) =>
        part
          .replace(/_/g, " ")
          .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
          .toLowerCase(),
      )
      .join(" ");
    return field ? [{ field, code: issue.code }] : [];
  });
  const fields = [...new Set(fieldIssues.map(({ field }) => field))];
  if (fields.length === 0) return "Invalid request.";
  const fieldList =
    fields.length === 1
      ? fields[0]
      : `${fields.slice(0, -1).join(", ")} and ${fields.at(-1)}`;
  const fieldsAreRequired = fieldIssues.every(
    ({ code }) => code === "too_small" || code === "invalid_type",
  );
  return `Invalid request: ${fieldList} ${fields.length === 1 ? "is" : "are"} ${fieldsAreRequired ? "required" : "invalid"
    }.`;
}

export async function reportHandledChatError(
  error: unknown,
  stage: string,
  extra?: Record<string, string | number | boolean | null>,
) {
  if (includedAllowanceError(error)) return;
  const reportedProvider = typeof extra?.provider === "string" && extra.provider !== "byok:deepseek"
    ? extra.provider
    : null;
  if (isOwnKeyAuthFailure(reportedProvider, error)) {
    return;
  }
  if (
    error instanceof Error &&
    (error.name === "AiPlanAccessError" ||
      error.name === "AiGatewayKeyRequiredError" ||
      error.name === "AiProviderAuthenticationError")
  ) {
    return;
  }
  const details = providerErrorDetails(error);
  await reportError({
    message: withProviderErrorDetails("AI chat request failed", details),
    url: "/api/ai/chat/stream",
    source: "handled",
    fingerprintKey: `ai-chat:${stage}:${details.errorClass}`,
    extra: { stage, ...details, ...extra },
  });
}

export const EMPTY_COMPLETION_TICKET_THRESHOLD = 50;

export async function reportEmptyCompletion(retryFailed: boolean, error: unknown) {
  if (retryFailed) {
    await reportHandledChatError(error, "empty-completion-retry");
    return;
  }

  await reportError({
    message: "AI chat returned an empty completion",
    url: "/api/ai/chat/stream",
    source: "handled",
    extra: { stage: "empty-completion" },
    minimumOccurrences: EMPTY_COMPLETION_TICKET_THRESHOLD,
    fingerprintKey: "ai-chat-empty-completion",
  });
}
