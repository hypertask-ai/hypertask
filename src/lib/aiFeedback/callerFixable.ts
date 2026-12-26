import { NAMED_REFUSAL_REASONS } from "@/lib/api/refusalReason";
import type { UserId } from "@/lib/ids";

export type FeedbackRefusal = { code?: string; field?: string; options?: readonly unknown[] };

const CALLER_FIXABLE_CODES = new Set<string>(["unrecognized_keys", "invalid_enum_value", "invalid_value", "invalid_type", "invalid_literal", "invalid_format", "too_small", "too_big", "not_found", "missing_field", "invalid_date", "invalid_range", "invalid_element", "max_length_exceeded", "unsupported_value", "unknown_mention", "ambiguous_mention", "agent_writing", ...NAMED_REFUSAL_REASONS]);

const CALLER_FIXABLE_WITHOUT_FIELD = new Set<string>(["unrecognized_keys", "invalid_enum_value", "invalid_value", ...NAMED_REFUSAL_REASONS]);

export function callerCanFix(refusal: FeedbackRefusal): boolean {
  if (!refusal.code) return false;
  if (!CALLER_FIXABLE_CODES.has(refusal.code)) return false;
  if (CALLER_FIXABLE_WITHOUT_FIELD.has(refusal.code)) return true;
  return Boolean(refusal.field);
}

export function callerCanFixRefusal(details: FeedbackRefusal | undefined, status: number): boolean {
  return status < 500 && callerCanFix(details ?? {});
}

const NAMED_FIELD_REFUSALS = new Set(["unrecognized_keys", "invalid_type", "invalid_literal", "invalid_union", "invalid_enum_value", "invalid_string", "invalid_date", "invalid_key", "too_small", "too_big", "not_multiple_of", "unrecognized", "custom", "unknown_mention", "ambiguous_mention", "agent_writing"]);
const LISTED_VALUE_REFUSALS = new Set(["unrecognized_keys", "invalid_enum_value", "unrecognized"]);

export function quietInputRefusal(input: { status?: number; errorCode?: string; field?: string }): boolean {
  const code = (input.errorCode ?? "").toLowerCase();
  if (input.status !== 400) return false;
  return LISTED_VALUE_REFUSALS.has(code) || (NAMED_FIELD_REFUSALS.has(code) && Boolean(input.field));
}

export const RECENTLY_FILED_HOURS = 24;

export function filedWithinLastDay(filedAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!filedAt) return false;
  const time = new Date(filedAt).getTime();
  if (Number.isNaN(time)) return false;
  return now.getTime() - time < RECENTLY_FILED_HOURS * 60 * 60 * 1000;
}

export function filedRecently<T extends { createdAt: Date | string }>(ticket: T | null | undefined, now: Date = new Date()): ticket is T {
  return filedWithinLastDay(ticket?.createdAt, now);
}

export async function quietFixableReports(userId?: UserId | number): Promise<boolean> {
  try {
    return true;
  } catch {
    return false;
  }
}
