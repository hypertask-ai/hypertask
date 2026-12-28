import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { hasValidCronAuthorization } from "@/lib/cronAuthorization";
import { FEATURE_FLAG_OWNER_USER_ID } from "@/lib/flags";
import { getRedis } from "@/lib/redis";
import {
  commentCopyDrifted,
  emptyDriftState,
  driftPassRecorded,
  type DriftState,
} from "@/lib/search/indexDrift";
import { DRIFT_STATE_KEY, postSearchIndexDriftCount, runIndexDriftRepair } from "@/lib/search/runIndexDriftRepair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export const DRIFT_LOCK_KEY = `${DRIFT_STATE_KEY}:lock`;
export const DRIFT_LOCK_TTL_MS = 360_000;
const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

type DriftRedis = Awaited<ReturnType<typeof getRedis>>;

function readState(raw: string | null): DriftState {
  if (!raw) return emptyDriftState();
  try {
    const parsed = JSON.parse(raw) as Partial<DriftState>;
    return {
      afterId: Number.isInteger(parsed.afterId) ? Number(parsed.afterId) : 0,
      found: Number.isInteger(parsed.found) ? Number(parsed.found) : 0,
      results: Array.isArray(parsed.results) ? parsed.results.filter((row) => row && typeof row.date === "string") : [],
      countPostedOn: typeof parsed.countPostedOn === "string" ? parsed.countPostedOn : "",
    };
  } catch (error) {
    console.warn("[search-index-drift] unreadable saved state, starting fresh", error instanceof Error ? error.message : String(error));
    return emptyDriftState();
  }
}

async function publishCount(state: DriftState, found: number, date: string): Promise<DriftState> {
  if (state.countPostedOn === date) return state;
  try {
    const posted = await postSearchIndexDriftCount(found, date);
    return posted ? { ...state, countPostedOn: date } : state;
  } catch (error) {
    console.log("[search-index-drift] count post failed", { error: String((error as Error)?.message ?? error).slice(0, 200) });
    return state;
  }
}

async function runDriftPass(redis: DriftRedis) {
  const state = readState(await redis.get(DRIFT_STATE_KEY));
  const today = new Date().toISOString().slice(0, 10);
  if (driftPassRecorded(state.results, today)) {
    const recorded = state.results.find((pass) => pass.date === today)?.found ?? 0;
    const posted = await publishCount(state, recorded, today);
    if (posted.countPostedOn !== state.countPostedOn) await redis.set(DRIFT_STATE_KEY, JSON.stringify(posted));
    console.log("[search-index-drift] pass complete, drift already recorded for today", { drift: recorded, today });
    return NextResponse.json({ skipped: "pass recorded today", today, drift: recorded, results: posted.results });
  }
  const result = await runIndexDriftRepair(state, {
    commentDrift: commentCopyDrifted,
  });
  const finished = result.passComplete && result.passFound != null
    ? await publishCount(result.state, result.passFound, today)
    : result.state;
  await redis.set(DRIFT_STATE_KEY, JSON.stringify(finished));
  const progress = `scanned ${result.scanned} reindexed ${result.reindexed} cursor ${result.state.afterId} found ${result.state.found} failed ${result.failed.length}`;
  console.log("[search-index-drift] pass progress", { passComplete: result.passComplete, drift: result.passFound, progress });
  for (const failure of result.failed.slice(0, 5)) {
    console.log("[search-index-drift] write failed task", { taskId: failure.id, stage: failure.stage, message: failure.message });
  }
  return NextResponse.json({
    scanned: result.scanned, reindexed: result.reindexed, passComplete: result.passComplete,
    passFound: result.passFound, afterId: finished.afterId, found: finished.found, results: finished.results,
    failed: result.failed,
  });
}

export async function GET(request: NextRequest) {
  if (!hasValidCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ message: "unauthorized" }, { status: 401 });
  }
  const redis = await getRedis();
  const lockToken = randomUUID();
  const acquired = await redis.set(DRIFT_LOCK_KEY, lockToken, "PX", DRIFT_LOCK_TTL_MS, "NX");
  if (acquired !== "OK") {
    console.log("[search-index-drift] skipped: drift repair already running");
    return NextResponse.json({ skipped: "drift repair already running" });
  }
  try {
    return await runDriftPass(redis);
  } finally {
    await redis.eval(RELEASE_LOCK_SCRIPT, 1, DRIFT_LOCK_KEY, lockToken).catch((error: unknown) => {
      console.warn("[search-index-drift] failed to release drift lock", error instanceof Error ? error.message : String(error));
      return undefined;
    });
  }
}
