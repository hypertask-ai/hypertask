import { findSharedAiAllowanceError } from "@/app/api/ai/_lib/allowanceError";

export function warnIfAllowanceRefused(error: unknown, route: string): string | null {
  const message = findSharedAiAllowanceError(error)?.message ?? null;
  if (message) console.warn("[ai] refused: included AI allowance used up", { route });
  return message;
}
