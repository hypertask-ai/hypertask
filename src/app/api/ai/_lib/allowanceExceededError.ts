import { SHARED_AI_ALLOWANCE_ERROR_NAME } from "@/app/api/ai/_lib/allowanceError";
import { DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE, SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE } from "@/lib/aiAllowancePolicy";

export class SharedAiAllowanceExceededError extends Error {
  readonly periodKey: string;

  constructor(periodKey: string, readonly reason: "month" | "day" | "demo" = "month", message?: string) {
    super(message ?? (reason === "day" ? DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE : SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE));
    this.name = SHARED_AI_ALLOWANCE_ERROR_NAME;
    this.periodKey = periodKey;
  }
}
