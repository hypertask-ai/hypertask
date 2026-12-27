import { randomUUID } from "node:crypto";
import { getTeamGatewayFunding } from "@/app/api/ai/_lib/byokKeys";
import { resolveTeamAllowancePolicy } from "@/app/api/ai/_lib/planAllowancePolicy";
import { modelCostUsd, modelPricing, reservePlanAllowance, settlePlanAllowance, type PlanAllowanceReservation } from "@/app/api/ai/_lib/sharedAllowance";
import type { BatchItemOutcome, BatchTextRequest } from "@/lib/ai/batch/batchJobs";
import { batchHoldMicroUsd, halfPriceMicroUsd, monthEndHoldUntilMs, upperBoundTokens } from "@/lib/ai/spend/remainingSpend";
import { aiAllowancePeriod } from "@/lib/aiAllowancePolicy";
import { getRedis } from "@/lib/redis";
import type { UserId, TeamId } from "@/lib/ids";
export const MIN_BATCH_HOLD_TTL_SECONDS = 48 * 60 * 60;
const RELEASE_IF_MATCHES = 'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end';
const intentKey = (id: string) => `ai-batch-hold:v1:${id}`;
const gatewayKey = (id: string) => `ai-batch-gateway:v1:${id}`;
const holdTtlSeconds = () => Math.max(aiAllowancePeriod().ttlSeconds, MIN_BATCH_HOLD_TTL_SECONDS);
type Intent = { status: "held" | "settled"; reservation: PlanAllowanceReservation; estimateMicroUsd: number };

function parseIntent(raw: string | null): Intent | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Intent;
    return parsed?.reservation?.id && (parsed.status === "held" || parsed.status === "settled") ? parsed : null;
  } catch (error) {
    console.warn("[ai-batch-hold] stored intent is unreadable", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}
async function readIntent(id: string): Promise<Intent | null> {
  return parseIntent(await (await getRedis()).get(intentKey(id)));
}
async function writeIntent(id: string, intent: Intent) {
  await (await getRedis()).set(intentKey(id), JSON.stringify(intent), "EX", holdTtlSeconds());
}
async function releaseOwnedKey(
  redis: Awaited<ReturnType<typeof getRedis>>,
  key: string,
  expectedValue: string,
): Promise<void> {
  if (typeof redis.eval === "function") {
    await redis.eval(RELEASE_IF_MATCHES, 1, key, expectedValue);
    return;
  }
  if ((await redis.get(key)) === expectedValue) await redis.del(key);
}
export async function holdPlanBatch(args: {
  idempotencyKey: string; teamId: TeamId | string; userId: UserId | number; gatewayKey: string; model: string; requests: BatchTextRequest[];
}): Promise<void> {
  if (await readIntent(args.idempotencyKey)) return;
  const funding = await getTeamGatewayFunding({ trustedTeamId: args.teamId });
  if (!funding || funding.source === "customer" || funding.apiKey !== args.gatewayKey) return;
  const policy = await resolveTeamAllowancePolicy(args.teamId, funding.source);
  if (policy.mode !== "plan") return;
  const redis = await getRedis();
  const key = intentKey(args.idempotencyKey);
  const lockValue = JSON.stringify({ status: "reserving", owner: randomUUID() });
  if (!await redis.set(key, lockValue, "EX", 60, "NX")) {
    if (await readIntent(args.idempotencyKey)) return;
    throw new Error("Batch spend hold is already in progress");
  }
  let reservation: PlanAllowanceReservation | null = null;
  try {
    const pricing = await modelPricing(args.model);
    const estimateMicroUsd = batchHoldMicroUsd(args.requests.map((request) => ({
      inputTokens: upperBoundTokens(`${request.instructions}\n${request.prompt}`), outputTokens: request.maxOutputTokens,
      inputUsdPerToken: pricing.inputUsdPerToken, outputUsdPerToken: pricing.outputUsdPerToken,
    })));
    reservation = await reservePlanAllowance({
      teamId: args.teamId, policy, gatewayApiKey: funding.apiKey, fundingSource: funding.source,
      amountUsd: estimateMicroUsd / 1_000_000, amountMicroUsd: estimateMicroUsd, lane: "visible", userId: args.userId,
      reservationId: args.idempotencyKey, holdUntilMs: monthEndHoldUntilMs(new Date()),
    });
    await writeIntent(args.idempotencyKey, { status: "held", reservation, estimateMicroUsd });
  } catch (error) {
    if (reservation) await settlePlanAllowance(reservation, 0, "error").catch((rollbackError: unknown) => {
      console.warn("[ai-batch-hold] reservation rollback failed", { errorName: rollbackError instanceof Error ? rollbackError.name : "unknown" });
    });
    await releaseOwnedKey(redis, key, lockValue).catch((releaseError: unknown) => {
      console.warn("[ai-batch-hold] lock release failed", { errorName: releaseError instanceof Error ? releaseError.name : "unknown" });
    });
    throw error;
  }
}

export async function rememberBatchGateway(idempotencyKey: string, gatewayBatchId: string): Promise<void> {
  if (!(await readIntent(idempotencyKey))) return;
  await (await getRedis()).set(gatewayKey(gatewayBatchId), idempotencyKey, "EX", holdTtlSeconds());
}

export async function releasePlanBatch(idempotencyKey: string): Promise<void> {
  const redis = await getRedis();
  const key = intentKey(idempotencyKey);
  const raw = await redis.get(key);
  const intent = parseIntent(raw);
  if (!raw || intent?.status !== "held") return;
  await settlePlanAllowance(intent.reservation, 0, "error");
  await releaseOwnedKey(redis, key, raw);
}

export async function settleHeldBatch(args: { gatewayBatchId: string; model: string; outcomes: BatchItemOutcome[] }): Promise<void> {
  let redis: Awaited<ReturnType<typeof getRedis>>;
  try {
    redis = await getRedis();
  } catch (error) {
    if (process.env.REDIS_URL) {
      console.warn("[ai-batch-hold] settlement skipped, Redis unavailable", { errorName: error instanceof Error ? error.name : "unknown" });
    }
    return;
  }
  const idempotencyKey = await redis.get(gatewayKey(args.gatewayBatchId));
  const intent = idempotencyKey ? await readIntent(idempotencyKey) : null;
  if (!idempotencyKey || !intent || intent.status !== "held") return;
  const pricing = await modelPricing(args.model);
  const normalUsd = args.outcomes.reduce((sum, outcome) => outcome.status !== "succeeded" ? sum : sum + modelCostUsd(pricing, outcome.usage.inputTokens, outcome.usage.outputTokens, outcome.usage.cachedInputTokens ?? 0, outcome.usage.cacheWriteInputTokens ?? 0), 0);
  await settlePlanAllowance(intent.reservation, halfPriceMicroUsd(normalUsd) / 1_000_000, "finish");
  await writeIntent(idempotencyKey, { ...intent, status: "settled" });
}
