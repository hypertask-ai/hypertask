export const RELEASE_IF_OWNER_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

export type LockReleaseRedis = {
  eval(script: string, numKeys: number, ...args: string[]): Promise<unknown>;
};

export async function releaseRedisLock(redis: LockReleaseRedis, key: string, token: string): Promise<boolean> {
  return Number(await redis.eval(RELEASE_IF_OWNER_SCRIPT, 1, key, token)) === 1;
}
