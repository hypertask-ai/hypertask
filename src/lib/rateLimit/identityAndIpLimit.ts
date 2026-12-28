import { createHash } from 'node:crypto'

import { getRedis } from '@/lib/redis'

export type IdentityAndIpLimit = {
  scope: string
  windowSeconds: number
  identityLimit: number
  ipLimit: number
}

const CLAIM_SCRIPT = `
local ip_count = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[1])

if ip_count > tonumber(ARGV[2]) then
  return {-1, ip_count}
end

local identity_count = redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[1])
return {identity_count, ip_count}
`

const hashValue = (value: string) =>
  createHash('sha256').update(value).digest('hex')

const withinLimit = (count: number, limit: number) =>
  Number.isFinite(count) && count > 0 && count <= limit

export async function claimIdentityAndIpLimit(
  limit: IdentityAndIpLimit,
  { identity, clientIp }: { identity: string; clientIp: string },
  nowMs = Date.now()
): Promise<boolean> {
  const window = Math.floor(nowMs / 1000 / limit.windowSeconds)
  const redis = await getRedis()
  const counts = (await redis.eval(
    CLAIM_SCRIPT,
    2,
    `${limit.scope}:ip:${hashValue(clientIp)}:${window}`,
    `${limit.scope}:identity:${hashValue(identity)}:${window}`,
    limit.windowSeconds,
    limit.ipLimit
  )) as [unknown, unknown]

  return (
    withinLimit(Number(counts?.[0]), limit.identityLimit) &&
    withinLimit(Number(counts?.[1]), limit.ipLimit)
  )
}
