import type { AgentId, ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { reportError } from "@/lib/errors/reportError";

export type AiUsageRecord = {
  userId: UserId | number | null;
  teamId?: TeamId | string | null;
  projectId?: ProjectId | number | null;
  taskId?: TaskId | number | null;
  agentId?: AgentId | string | null;
  provider: string;
  model: string;
  feature: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  totalTokens?: number;
  costUsd?: number | null;
  latencyMs?: number;
  promptId?: string;
  promptVersion?: string;
  outcome?: string;
  traceId?: string;
};

const SAFE_META_KEYS = ["modelName", "table", "column", "target", "constraint", "field_name"] as const;
const SAFE_NAME = /^[A-Za-z0-9_."\- ]{1,80}$/;

export function describeUsagePersistenceError(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!error || typeof error !== "object") return out;
  const { name, code, meta } = error as { name?: unknown; code?: unknown; meta?: unknown };
  if (typeof name === "string" && SAFE_NAME.test(name)) out.errorName = name;
  if (typeof code === "string" && SAFE_NAME.test(code)) out.prismaCode = code;
  if (meta && typeof meta === "object") {
    for (const key of SAFE_META_KEYS) {
      const value = (meta as Record<string, unknown>)[key];
      const names = (Array.isArray(value) ? value : [value]).filter(
        (item): item is string => typeof item === "string" && SAFE_NAME.test(item),
      );
      if (names.length) out[`meta_${key}`] = names.join(",").slice(0, 200);
    }
  }
  return out;
}

export async function logAiUsage(row: AiUsageRecord): Promise<void> {
  try {
    await prisma.aiUsage.create({ data: row });
  } catch (error) {
    await reportError({
      message: "AI usage persistence failed",
      source: "server",
      fingerprintKey: "ai-usage-persistence",
      extra: { route: "modelProvider", stage: "usage-persistence", ...describeUsagePersistenceError(error) },
    }).catch((reportFailure: unknown) => {
      console.warn("[ai/usage] Could not report the AI usage persistence failure", reportFailure instanceof Error ? reportFailure.name : "unknown");
    });
  }
}
