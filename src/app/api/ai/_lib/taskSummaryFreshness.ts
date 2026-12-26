import { randomUUID } from "node:crypto";
import { scheduleJobById } from "@/lib/qstash";
import { getRedis } from "@/lib/redis";

const SUMMARY_QUEUE_PATH = "/api/queues/FAST/generateSummaryQueue";
const VIEW_REFRESH_LOCK_SECONDS = 60;
const VIEW_REFRESH_DELAY_SECONDS = 5;
const COMPARE_AND_DELETE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0';

const staleMarkerKey = (taskId: number) => `ai-summary:stale:${taskId}`;
const viewRefreshLockKey = (taskId: number) => `ai-summary:view-refresh:${taskId}`;
const viewRefreshJobId = (taskId: number) => `ai-summary-view-for-taskId:${taskId}`;

function warnLockReleaseFailed(error: unknown): void {
  console.warn("[taskSummaries] Could not release the summary refresh lock", error instanceof Error ? error.message : "unknown error");
}

export type SummaryOnViewDecision = "off" | "fresh" | "coalesced" | "scheduled" | "unavailable";

export async function taskSummaryOnViewEnabled(userId: number | null | undefined) {
  if (!userId) return false;
  try {
    return true;
  } catch (error) {
    console.error("[taskSummaries] Summary-on-view switch lookup failed; keeping scheduled runs", error);
    return false;
  }
}

export async function markTaskSummaryStale(taskId: number): Promise<boolean> {
  try {
    const redis = await getRedis();
    const version = await redis.incr(staleMarkerKey(taskId));
    return Number.isFinite(version);
  } catch (error) {
    console.error("[taskSummaries] Could not mark summary out of date for task", taskId, error);
    return false;
  }
}

export async function markTaskSummariesStale(taskIds: number[]): Promise<number> {
  if (taskIds.length === 0) return 0;
  try {
    const redis = await getRedis();
    const pipeline = redis.pipeline();
    for (const taskId of taskIds) pipeline.incr(staleMarkerKey(taskId));
    const results = await pipeline.exec();
    return results?.filter(([error, value]) => !error && value).length ?? 0;
  } catch (error) {
    console.error("[taskSummaries] Could not mark summaries out of date for tasks", taskIds.length, error);
    return 0;
  }
}

export async function readTaskSummaryStaleMarker(
  taskId: number,
): Promise<string | null> {
  try {
    const redis = await getRedis();
    return await redis.get(staleMarkerKey(taskId));
  } catch (error) {
    console.error("[taskSummaries] Could not read the out-of-date mark for task", taskId, error);
    return null;
  }
}

export async function clearTaskSummaryStaleMarker(taskId: number, marker: string | null): Promise<void> {
  if (!marker) return;
  try {
    const redis = await getRedis();
    await redis.eval(COMPARE_AND_DELETE_SCRIPT, 1, staleMarkerKey(taskId), marker);
  } catch (error) {
    console.error("[taskSummaries] Could not clear the out-of-date mark for task", taskId, error);
  }
}

export async function resolveTaskSummaryOwner(taskId: number): Promise<number | null> {
  try {
    const { default: prisma } = await import("@/lib/prisma");
    const task = await prisma.task.findFirst({ where: { id: taskId }, select: { userId: true, status: true } });
    if (task && task.status !== "Deleted") return task.userId;
    await clearTaskSummaryStaleMarker(taskId, await readTaskSummaryStaleMarker(taskId));
    return null;
  } catch (error) {
    console.warn("[taskSummaries] Could not read the ticket owner", taskId, error);
    return null;
  }
}

export async function requestTaskSummaryRefreshOnView(args: {
  taskId: number;
  ownerUserId?: number | null;
}): Promise<SummaryOnViewDecision> {
  const enabled = await taskSummaryOnViewEnabled(args.ownerUserId);
  if (!enabled) return "off";
  const marked = await readTaskSummaryStaleMarker(args.taskId);
  if (!marked) return "fresh";

  const redis = await getRedis().catch((error) => {
    console.error("[taskSummaries] Could not refresh summary on view for task", args.taskId, error);
    return null;
  });
  if (!redis) return "unavailable";

  const lockKey = viewRefreshLockKey(args.taskId);
  const token = randomUUID();
  try {
    const claimed = await redis.set(
      lockKey,
      token,
      "EX",
      VIEW_REFRESH_LOCK_SECONDS,
      "NX",
    );
    if (claimed !== "OK") return "coalesced";

    const scheduled = await scheduleJobById({
      jobId: viewRefreshJobId(args.taskId),
      path: SUMMARY_QUEUE_PATH,
      body: { taskId: args.taskId },
      notBefore: Math.floor(Date.now() / 1000) + VIEW_REFRESH_DELAY_SECONDS,
    });
    if (!scheduled) {
      await redis.eval(COMPARE_AND_DELETE_SCRIPT, 1, lockKey, token).catch(warnLockReleaseFailed);
      return "coalesced";
    }
    return "scheduled";
  } catch (error) {
    await redis.eval(COMPARE_AND_DELETE_SCRIPT, 1, lockKey, token).catch(warnLockReleaseFailed);
    console.error("[taskSummaries] Could not refresh summary on view for task", args.taskId, error);
    return "unavailable";
  }
}
