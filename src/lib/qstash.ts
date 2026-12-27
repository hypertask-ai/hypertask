import { randomUUID } from "node:crypto";
import { premergeStubEnabled } from "./premergeStubs";
import { Client } from "@upstash/qstash";
import { verifySignature, verifySignatureAppRouter } from "@upstash/qstash/nextjs";
import type { NextApiHandler } from "next";
import { getRedis } from "@/lib/redis";

let qstashClient: Client | undefined;

export function qstashCallbackBase(): string {
  const b =
    process.env.QSTASH_CALLBACK_BASE_URL ||
    process.env.NEXT_PUBLIC_BASEURL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "";
  const base = b.trim().replace(/\/+$/, "");
  if (!base) {
    throw new Error(
      "Missing QStash callback base URL; set QSTASH_CALLBACK_BASE_URL, NEXT_PUBLIC_BASEURL, or NEXT_PUBLIC_APP_URL."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new Error(
      "Malformed QStash callback base URL; expected a valid http(s) URL."
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      "Malformed QStash callback base URL; expected protocol http:// or https://."
    );
  }

  return base;
}

function requireNonEmptyEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name}; QStash jobs must fail fast instead of being silently dropped.`);
  }
  if (/\s/.test(value)) {
    throw new Error(`Malformed ${name}; value must not contain whitespace.`);
  }
  return value;
}

function requireHttpUrlEnv(name: string): string {
  const value = requireNonEmptyEnv(name);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Malformed ${name}; expected a valid http(s) URL.`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Malformed ${name}; expected protocol http:// or https://.`);
  }
  return value;
}

function assertQstashSigningEnv() {
  requireNonEmptyEnv("QSTASH_CURRENT_SIGNING_KEY");
  requireNonEmptyEnv("QSTASH_NEXT_SIGNING_KEY");
}

export function assertQstashRuntimeEnv() {
  premergeStubEnabled("queue");
  requireNonEmptyEnv("QSTASH_TOKEN");
  requireHttpUrlEnv("QSTASH_URL");
  qstashCallbackBase();
  assertQstashSigningEnv();
}

export function getQstashClient() {
  assertQstashRuntimeEnv();
  if (!qstashClient) {
    qstashClient = new Client({
      token: process.env.QSTASH_TOKEN!.trim(),
      baseUrl: process.env.QSTASH_URL!.trim(),
    });
  }
  return qstashClient;
}

export function withQstashSignature(handler: NextApiHandler): NextApiHandler {
  let signedHandler: NextApiHandler | undefined;
  return (req, res) => {
    assertQstashRuntimeEnv();
    if (!signedHandler) {
      signedHandler = verifySignature(handler, {
        currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!.trim(),
        nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!.trim(),
      });
    }
    return signedHandler(req, res);
  };
}

export function withQstashSignatureAppRouter(handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    assertQstashRuntimeEnv();
    if (!request.headers.get("upstash-signature")) {
      return new Response("`Upstash-Signature` header is missing", { status: 400 });
    }
    return verifySignatureAppRouter(handler, {
      currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!.trim(),
      nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!.trim(),
    })(request);
  };
}

const msgIdKey = (path: string, jobId: string) => `qstash:msgid:${path}:${jobId}`;
const lockKey = (path: string, jobId: string) => `qstash:lock:${path}:${jobId}`;
const versionKey = (path: string, jobId: string) => `qstash:version:${path}:${jobId}`;
const MSGID_TTL_SECONDS = 60 * 60 * 24 * 8;
const SCHEDULE_LOCK_TTL_SECONDS = 10;
const SCHEDULE_LOCK_WAIT_MS = 5000;
const SCHEDULE_LOCK_RETRY_MS = 20;
const RELEASE_LOCK_SCRIPT =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end';
const STORE_MESSAGE_SCRIPT =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3]) return 1 else return 0 end';

type Redis = Awaited<ReturnType<typeof getRedis>>;

export interface PublishOpts {
  path: string;
  body: unknown;
  notBefore?: number;
}

function extractMessageId(res: unknown): string | undefined {
  if (Array.isArray(res)) return (res[0] as { messageId?: string })?.messageId;
  return (res as { messageId?: string })?.messageId;
}

const premergeJobKey = (path: string, jobId: string) => `premerge:qstash:${path}:${jobId}`;

async function recordPremergeJob(opts: PublishOpts & { jobId?: string }) {
  const messageId = `premerge-${randomUUID()}`;
  const job = { path: opts.path, jobId: opts.jobId ?? messageId, notBefore: opts.notBefore ?? null, messageId };
  const redis = await getRedis();
  await redis.set(premergeJobKey(job.path, job.jobId), JSON.stringify(job), "EX", MSGID_TTL_SECONDS);
  console.info("[premerge-queue] scheduled", JSON.stringify(job));
  return { messageId };
}

export async function publishJob(opts: PublishOpts) {
  if (premergeStubEnabled("queue")) return recordPremergeJob(opts);
  const url = `${qstashCallbackBase()}${opts.path}`;
  return getQstashClient().publishJSON({
    url,
    body: opts.body as object,
    notBefore: opts.notBefore,
  });
}

async function nextJobVersion(redis: Redis, path: string, jobId: string) {
  if (typeof redis.incr !== "function") return 0;
  const key = versionKey(path, jobId);
  const version = Number(await redis.incr(key));
  if (typeof redis.expire === "function") await redis.expire(key, MSGID_TTL_SECONDS);
  return version;
}

async function currentJobVersion(redis: Redis, path: string, jobId: string) {
  if (typeof redis.get !== "function") return 0;
  const value = await redis.get(versionKey(path, jobId));
  return value ? Number(value) : 0;
}

async function acquireJobLock(redis: Redis, lock: string, token: string) {
  if (typeof redis.set !== "function") return false;
  const deadline = Date.now() + SCHEDULE_LOCK_WAIT_MS;
  for (;;) {
    if ((await redis.set(lock, token, "EX", SCHEDULE_LOCK_TTL_SECONDS, "NX")) === "OK") return true;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for QStash job lock: ${lock}`);
    }
    await new Promise((resolve) => setTimeout(resolve, SCHEDULE_LOCK_RETRY_MS));
  }
}

async function releaseJobLock(redis: Redis, lock: string, token: string) {
  try {
    if (typeof redis.eval === "function") {
      await redis.eval(RELEASE_LOCK_SCRIPT, 1, lock, token);
    }
  } catch (error) {
    console.warn("[qstash] Could not release the job lock", error instanceof Error ? error.message : String(error));
  }
}

async function cancelMessage(messageId: string) {
  try {
    await getQstashClient().messages.cancel([messageId]);
  } catch (error) {
    console.warn("[qstash] Could not cancel the queued message", error instanceof Error ? error.message : String(error));
  }
}

async function cancelTrackedMessage(redis: Redis, jobId: string, path: string) {
  const key = msgIdKey(path, jobId);
  const messageId = await redis.get(key);
  if (!messageId) return;
  await cancelMessage(messageId);
  await redis.del(key);
}

async function storeMessageId(redis: Redis, path: string, jobId: string, version: number, messageId: string) {
  const key = msgIdKey(path, jobId);
  if (version > 0 && typeof redis.eval === "function") {
    const stored = await redis.eval(
      STORE_MESSAGE_SCRIPT,
      2,
      versionKey(path, jobId),
      key,
      String(version),
      messageId,
      String(MSGID_TTL_SECONDS),
    );
    return Number(stored) === 1;
  }
  if (version > 0 && (await currentJobVersion(redis, path, jobId)) > version) return false;
  await redis.set(key, messageId, "EX", MSGID_TTL_SECONDS);
  return true;
}

export async function scheduleJobById(opts: PublishOpts & { jobId: string }) {
  if (premergeStubEnabled("queue")) return recordPremergeJob(opts);
  const redis = await getRedis();
  const version = await nextJobVersion(redis, opts.path, opts.jobId);
  const lock = lockKey(opts.path, opts.jobId);
  const token = randomUUID();
  const locked = await acquireJobLock(redis, lock, token);
  try {
    if (version > 0 && (await currentJobVersion(redis, opts.path, opts.jobId)) > version) {
      return undefined;
    }
    await cancelTrackedMessage(redis, opts.jobId, opts.path);
    const res = await publishJob(opts);
    const messageId = extractMessageId(res);
    if (messageId) {
      const stored = await storeMessageId(redis, opts.path, opts.jobId, version, messageId);
      if (!stored) {
        await cancelMessage(messageId);
        return undefined;
      }
    }
    return res;
  } finally {
    if (locked) await releaseJobLock(redis, lock, token);
  }
}

export async function cancelJobById(jobId: string, path: string): Promise<void> {
  if (premergeStubEnabled("queue")) {
    const redis = await getRedis();
    await redis.del(premergeJobKey(path, jobId));
    console.info("[premerge-queue] cancelled", JSON.stringify({ path, jobId }));
    return;
  }
  const redis = await getRedis();
  await nextJobVersion(redis, path, jobId);
  const lock = lockKey(path, jobId);
  const token = randomUUID();
  const locked = await acquireJobLock(redis, lock, token);
  try {
    await cancelTrackedMessage(redis, jobId, path);
  } finally {
    if (locked) await releaseJobLock(redis, lock, token);
  }
}
