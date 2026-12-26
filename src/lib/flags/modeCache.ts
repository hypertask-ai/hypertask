import type { FeatureFlagMode } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentId } from "@/lib/ids";

export type RawFlagMode = { key: string; mode: FeatureFlagMode };
export const FLAG_MODE_CACHE_KEY = "flags:raw-modes:7042";
export const FLAG_MODE_GENERATION_KEY = `${FLAG_MODE_CACHE_KEY}:generation`;
export const FLAG_MODE_WRITERS_KEY = `${FLAG_MODE_CACHE_KEY}:writers`;
export type FlagCacheAudience = "agent" | "cli";
export const flagModeScope = new AsyncLocalStorage<{ audience?: FlagCacheAudience; modes?: Promise<RawFlagMode[] | null> }>();

export function upstashFlagAudience(
  token: string | null | undefined,
  agentId: AgentId | string | null | undefined,
): FlagCacheAudience | undefined {
  if (typeof agentId === "string" && agentId.length > 0) return "agent";
  if (token?.startsWith("htk_")) return "cli";
  return undefined;
}

export function flagCacheSkipsUpstash(audience: FlagCacheAudience | "human" | undefined): boolean {
  return audience === "agent" || audience === "cli";
}

export const FLAG_SNAPSHOT_MAX_AGE_MS = 60_000;
const configuredCacheMs = Number(process.env.FLAG_PROCESS_CACHE_MS ?? FLAG_SNAPSHOT_MAX_AGE_MS);
const PROCESS_FLAG_CACHE_MS = Number.isFinite(configuredCacheMs)
  ? Math.min(FLAG_SNAPSHOT_MAX_AGE_MS, Math.max(0, configuredCacheMs))
  : FLAG_SNAPSHOT_MAX_AGE_MS;
let processFlagCache: { expiresAt: number; rows: RawFlagMode[] } | undefined;
let processFlagCacheGeneration = 0;

export function flagCacheGeneration(): number {
  return processFlagCacheGeneration;
}

export function readProcessFlagCache(): RawFlagMode[] | undefined {
  return processFlagCache && processFlagCache.expiresAt > Date.now() ? processFlagCache.rows : undefined;
}

export function storeProcessFlagCache(rows: RawFlagMode[], readAt: number, generation: number): boolean {
  if (generation !== processFlagCacheGeneration) return false;
  if (PROCESS_FLAG_CACHE_MS > 0) {
    processFlagCache = { expiresAt: readAt + PROCESS_FLAG_CACHE_MS, rows };
  }
  return true;
}

export function clearProcessFlagCache(): void {
  processFlagCache = undefined;
  processFlagCacheGeneration++;
}

export function withFeatureFlagSnapshot<T>(run: () => T, audience = flagModeScope.getStore()?.audience): T {
  return flagModeScope.run({ audience }, run);
}

export function releaseFlagSnapshotUnless(skipUpstash: boolean): void {
  if (!skipUpstash) clearProcessFlagCache();
}

export async function flagCacheCommand<T>(operation: Promise<T>, timeoutMs = 100): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Flag cache unavailable")), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function withFlagModeInvalidation<T>(write: () => Promise<T>): Promise<T> {
  const result = await write();
  clearProcessFlagCache();
  const scope = flagModeScope.getStore();
  if (scope) scope.modes = undefined;
  if (process.env.REDIS_URL && !flagCacheSkipsUpstash(scope?.audience)) {
    try {
      await flagCacheCommand((async () => {
        const { getRedis } = await import("@/lib/redis");
        const redis = await getRedis();
        await redis.eval(`
          redis.call('SET', KEYS[1], '1', 'EX', 5)
          redis.call('INCR', KEYS[2])
          return redis.call('DEL', KEYS[3])
        `, 3, FLAG_MODE_WRITERS_KEY, FLAG_MODE_GENERATION_KEY, FLAG_MODE_CACHE_KEY);
      })(), 500);
    } catch (error) {
      console.warn("[feature-flags] cache invalidation failed", error);
    } finally {
      clearProcessFlagCache();
      if (scope) scope.modes = undefined;
    }
  }
  return result;
}
