export class PlanLimitRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanLimitRefusal";
  }
}

export function planLimitRefusalMessage(error: unknown): string | null {
  const response = (error as { response?: { status: number; data?: { code?: string; message?: unknown } } } | null)?.response;
  if (response?.status !== 402 || response.data?.code !== "PLAN_LIMIT_REACHED") return null;

  return typeof response.data.message === "string"
    ? response.data.message
    : null;
}
