import toast from "react-hot-toast";
import { toErrorMessage } from "@/lib/api/errorMessage";
import { NAMED_REFUSAL_REASONS, REFUSAL_REASON } from "@/lib/api/refusalReason";
import { reportClientError } from "@/lib/telemetry/reportClientError";
import { recordErrorBreadcrumb } from "@/lib/telemetry/errorBreadcrumbs";

export type UserErrorBucket = "user" | "transient" | "bug";

export type UserErrorOptions = {
  action: string;
  fallback: string;
  bucket?: UserErrorBucket;
  status?: number;
};

export type NotifyErrorOptions = UserErrorOptions & {
  toastId?: string;
  silent?: boolean;
};

export type ClassifiedUserError = {
  bucket: UserErrorBucket;
  userMessage: string;
  rawMessage: string;
  status?: number;
  code?: string;
  stack?: string;
};

const USER_STATUSES = new Set([400, 401, 402, 403, 404, 405, 409, 410, 413, 415, 422]);
const TRANSIENT_STATUSES = new Set([408, 429, 502, 503, 504]);
const TRANSIENT_CODES = new Set<string>([REFUSAL_REASON.rateLimited, "ECONNABORTED", "ETIMEDOUT", "ERR_NETWORK", "ERR_CANCELED"]);
const TRANSIENT_MESSAGES = new Set(["Network Error", "Failed to fetch"]);
const USER_CODES = new Set<string>(NAMED_REFUSAL_REASONS.filter((reason) => reason !== REFUSAL_REASON.rateLimited));

type ErrorShape = {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  status?: unknown;
  code?: unknown;
  response?: { status?: unknown; data?: unknown };
  refusal?: { status?: unknown; reason?: unknown };
};

function shapeOf(error: unknown): ErrorShape {
  return error && typeof error === "object" ? (error as ErrorShape) : {};
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function codeOf(shape: ErrorShape): string | undefined {
  const data = shape.response?.data;
  const dataCode = data && typeof data === "object" ? stringOf((data as { code?: unknown }).code) : undefined;
  return dataCode ?? stringOf(shape.refusal?.reason) ?? stringOf(shape.code);
}

function serverMessageOf(data: unknown): string {
  return data && typeof data === "object" ? toErrorMessage(data, "") : "";
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function bucketOf(shape: ErrorShape, status: number | undefined, code: string | undefined, ownMessage: string): UserErrorBucket {
  if (status !== undefined && TRANSIENT_STATUSES.has(status)) return "transient";
  if (code !== undefined && TRANSIENT_CODES.has(code)) return "transient";
  if (shape.name === "AbortError" || TRANSIENT_MESSAGES.has(ownMessage) || isOffline()) return "transient";
  if (status !== undefined && USER_STATUSES.has(status)) return "user";
  if (code !== undefined && USER_CODES.has(code)) return "user";
  return "bug";
}

function userMessageOf(bucket: UserErrorBucket, serverMessage: string, ownMessage: string, hasResponse: boolean, fallback: string): string {
  if (bucket === "bug") return fallback;
  if (serverMessage) return serverMessage;
  if (bucket === "user" && !hasResponse && ownMessage) return ownMessage;
  return fallback;
}

export function classifyUserError(error: unknown, options: UserErrorOptions): ClassifiedUserError {
  const shape = shapeOf(error);
  const status = options.status ?? numberOf(shape.response?.status) ?? numberOf(shape.refusal?.status) ?? numberOf(shape.status);
  const code = codeOf(shape);
  const serverMessage = serverMessageOf(shape.response?.data);
  const ownMessage = toErrorMessage(error, "");
  const bucket = options.bucket ?? bucketOf(shape, status, code, ownMessage);
  const stack = stringOf(shape.stack);
  return {
    bucket,
    userMessage: userMessageOf(bucket, serverMessage, ownMessage, shape.response !== undefined, options.fallback),
    rawMessage: serverMessage || ownMessage || options.fallback,
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(stack ? { stack } : {}),
  };
}

export function notifyError(error: unknown, options: NotifyErrorOptions): ClassifiedUserError {
  const classified = classifyUserError(error, options);
  recordErrorBreadcrumb(`action:${options.action}`);
  if (!options.silent) toast.error(classified.userMessage, options.toastId ? { id: options.toastId } : undefined);
  if (classified.bucket === "bug") {
    reportClientError({
      source: "notifyError",
      reportSource: "handled",
      message: `${options.action}: ${classified.rawMessage}`,
      stack: classified.stack,
      extra: {
        action: options.action,
        bucket: classified.bucket,
        status: classified.status ?? null,
        code: classified.code ?? null,
      },
    });
  }
  return classified;
}
