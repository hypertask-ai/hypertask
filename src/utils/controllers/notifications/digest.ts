import { getRedis } from "@/lib/redis";
import { publishJob } from "@/lib/qstash";

export const NOTIFICATION_DIGEST_QUEUE_PATH =
  "/api/queues/notificationDigestQueue";

export function digestWindowSeconds(): number {
  const raw = Number(process.env.NOTIFICATION_DIGEST_DELAY_SECONDS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 300;
}

const pendingTtlSeconds = () => digestWindowSeconds() + 120;

const graceSeconds = () => Math.min(120, Math.floor(digestWindowSeconds() / 2));

const pendingKey = (userId: number, taskId: number) =>
  `notif:digest:pending:${userId}:${taskId}`;

const releasedKey = (userId: number, taskId: number, since: string) =>
  `notif:digest:released:${userId}:${taskId}:${since}`;

const RELEASE_DIGEST_WINDOW =
  'local claim = redis.call("GET", KEYS[1]) if claim and cjson.decode(claim).since == ARGV[1] then redis.call("RENAME", KEYS[1], KEYS[2]) return 1 end return 0';

const lastDigestedKey = (userId: number, taskId: number) =>
  `notif:digest:last:${userId}:${taskId}`;

const LAST_DIGESTED_TTL_SECONDS = 60 * 60 * 24;

export async function getLastDigestedAt(
  userId: number,
  taskId: number
): Promise<Date | undefined> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(lastDigestedKey(userId, taskId));
    if (!raw) return undefined;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  } catch (error) {
    console.warn("[notification-digest] Could not read the last digest time", error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

export async function setLastDigestedAt(
  userId: number,
  taskId: number,
  at: Date
): Promise<boolean> {
  try {
    const redis = await getRedis();
    await redis.set(
      lastDigestedKey(userId, taskId),
      at.toISOString(),
      "EX",
      LAST_DIGESTED_TTL_SECONDS
    );
    return true;
  } catch (error) {
    console.warn("[notification-digest] Could not save the last digest time", error instanceof Error ? error.message : String(error));
    return false;
  }
}

export interface DigestJobBody {
  userId: number;
  taskId: number;
  since: string;
}

export interface DigestFallback {
  type: string;
  body: Record<string, unknown>;
}

interface ClaimValue {
  since: string;
  fallback?: DigestFallback;
}

export async function getDigestFallback(
  userId: number,
  taskId: number,
  since?: string
): Promise<DigestFallback | undefined> {
  try {
    const redis = await getRedis();
    const raw = await redis.get(since ? releasedKey(userId, taskId, since) : pendingKey(userId, taskId));
    if (!raw) return undefined;
    return (JSON.parse(raw) as ClaimValue).fallback;
  } catch (error) {
    console.warn("[notification-digest] Could not read the pending digest fallback", error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

export async function enqueueDigest(
  userId: number,
  taskId: number,
  fallback?: DigestFallback
): Promise<boolean> {
  try {
    const redis = await getRedis();
    const openedAt = new Date();
    const since = new Date(openedAt.getTime() - graceSeconds() * 1000);
    const claim: ClaimValue = { since: since.toISOString(), fallback };
    const claimed = await redis.set(
      pendingKey(userId, taskId),
      JSON.stringify(claim),
      "EX",
      pendingTtlSeconds(),
      "NX"
    );

    if (claimed !== "OK") return true;

    const body: DigestJobBody = {
      userId,
      taskId,
      since: since.toISOString(),
    };

    const job = {
      path: NOTIFICATION_DIGEST_QUEUE_PATH,
      body,
      notBefore: Math.floor(openedAt.getTime() / 1000) + digestWindowSeconds(),
    };

    try {
      await publishJob(job);
    } catch (publishError) {
      console.warn("[notification-digest] First digest publish failed, retrying", publishError instanceof Error ? publishError.message : String(publishError));
      await publishJob(job);
    }

    return true;
  } catch (error) {
    console.log("🤔 ~ enqueueDigest ~ falling back to immediate send:", error);
    try {
      const redis = await getRedis();
      await redis.del(pendingKey(userId, taskId));
    } catch (cleanupError) {
      console.warn("[notification-digest] Could not clear the pending digest after a failed enqueue", cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
    }
    return false;
  }
}

export async function clearDigestWindow(userId: number, taskId: number) {
  try {
    const redis = await getRedis();
    await redis.del(pendingKey(userId, taskId));
  } catch (error) {
    console.warn("[notification-digest] Could not clear the digest window", error instanceof Error ? error.message : String(error));
  }
}

export async function releaseDigestWindow(userId: number, taskId: number, since: string): Promise<void> {
  try {
    const redis = await getRedis();
    await redis.eval(RELEASE_DIGEST_WINDOW, 2, pendingKey(userId, taskId), releasedKey(userId, taskId, since), since);
  } catch (error) {
    console.warn("[notification-digest] Could not release the digest window", error instanceof Error ? error.message : String(error));
  }
}

export async function clearDigestFallback(userId: number, taskId: number, since: string): Promise<void> {
  try {
    const redis = await getRedis();
    await redis.del(releasedKey(userId, taskId, since));
  } catch (error) {
    console.warn("[notification-digest] Could not clear the sent digest fallback", error instanceof Error ? error.message : String(error));
  }
}
