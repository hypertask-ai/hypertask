import { BILLED_SNAPSHOT_MAX_AGE_MS, EXPIRE_RESERVATION_SCRIPT } from "./billedAllowance";

export const RECONCILE_LEGACY_SCRIPT = `
local previousSystem = tonumber(redis.call("GET", KEYS[4]) or "0")
local currentSystem = tonumber(ARGV[1])
local systemDelta = math.max(currentSystem - previousSystem, 0)
local pending = tonumber(redis.call("GET", KEYS[3]) or "0")
local fromPending = math.min(pending, systemDelta)
pending = pending - fromPending
local remaining = systemDelta - fromPending
local visible = tonumber(redis.call("GET", KEYS[1]) or "0")
local fromVisible = math.min(visible, remaining)
redis.call("SET", KEYS[1], visible - fromVisible, "EX", ARGV[2])
redis.call("INCRBY", KEYS[2], fromPending + fromVisible)
redis.call("EXPIRE", KEYS[2], ARGV[2])
redis.call("SET", KEYS[3], pending, "EX", ARGV[2])
redis.call("SET", KEYS[4], currentSystem, "EX", ARGV[2])
if ARGV[3] == "1" then redis.call("SET", KEYS[5], "1", "EX", ARGV[2]) end
return fromPending + fromVisible
`;

export const RESERVE_SCRIPT = `
${EXPIRE_RESERVATION_SCRIPT}
local expired = redis.call("ZRANGEBYSCORE", KEYS[2], "-inf", ARGV[1])
for _, member in ipairs(expired) do
  expireReservation(member, KEYS[1], KEYS[2], ARGV[6], tonumber(ARGV[1]))
end
local committed = tonumber(redis.call("GET", KEYS[1]) or "0")
local active = redis.call("ZRANGE", KEYS[2], 0, -1)
local reserved = 0
for _, member in ipairs(active) do
  local amount = string.match(member, "|(%d+)$")
  if amount then reserved = reserved + tonumber(amount) end
end
local requested = tonumber(ARGV[2])
local cap = tonumber(ARGV[3])
local pending = ARGV[7] == "1" and tonumber(redis.call("GET", KEYS[3]) or "0") or 0
if committed + reserved + pending + requested > cap then
  if #expiredBilled > 0 then return {0, committed + pending, reserved, cjson.encode(expiredBilled)} end
  return 0
end
redis.call("ZADD", KEYS[2], ARGV[4], ARGV[5])
redis.call("EXPIRE", KEYS[1], ARGV[6])
redis.call("EXPIRE", KEYS[2], ARGV[6])
if #expiredBilled > 0 then return {1, committed + pending, reserved, cjson.encode(expiredBilled)} end
return 1
`;

export const SETTLE_AND_REMEMBER_SCRIPT = `
local removed = redis.call("ZREM", KEYS[2], ARGV[1])
if removed == 0 then return 0 end
redis.call("INCRBY", KEYS[1], ARGV[2])
redis.call("EXPIRE", KEYS[1], ARGV[3])
if ARGV[6] == "1" then local directKey, replaced = string.gsub(KEYS[1], ":committed$", ":direct-anthropic")
  if replaced > 0 then redis.call("INCRBY", directKey, ARGV[2]) redis.call("EXPIRE", directKey, ARGV[3]) end redis.call("SET", KEYS[4], ARGV[4], "EX", ARGV[3], "NX") return 1 end
redis.call("ZADD", KEYS[3], ARGV[4], ARGV[1] .. "|" .. ARGV[2])
redis.call("ZREMRANGEBYSCORE", KEYS[3], "-inf", ARGV[5])
redis.call("EXPIRE", KEYS[3], ARGV[3])
redis.call("SET", KEYS[4], ARGV[4], "EX", ARGV[3], "NX")
return 1
`;

export const RESYNC_TO_GATEWAY_SCRIPT = `
redis.call("SET", KEYS[3], ARGV[5], "EX", ARGV[4], "NX")
local journalCoversDelay = tonumber(redis.call("GET", KEYS[3])) <= tonumber(ARGV[3])
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", ARGV[2])
local recentlySettled = 0
for _, member in ipairs(redis.call("ZRANGE", KEYS[2], 0, -1)) do
  local amount = string.match(member, "|(%d+)$")
  if amount then recentlySettled = recentlySettled + tonumber(amount) end
end
local committed = tonumber(redis.call("GET", KEYS[1]) or "0")
local legacyPending = KEYS[4] and tonumber(redis.call("GET", KEYS[4]) or "0") or 0
local directKey, replaced = string.gsub(KEYS[1], ":committed$", ":direct-anthropic") local directSpend = replaced > 0 and tonumber(redis.call("GET", directKey) or "0") or 0
local observed = math.max(tonumber(ARGV[1]) - legacyPending, 0) + directSpend
local resynced = math.max(observed, committed)
if journalCoversDelay then
  resynced = math.max(observed, math.min(committed, observed + recentlySettled))
end
redis.call("SET", KEYS[1], resynced, "EX", ARGV[4])
return committed - resynced
`;

export const INITIALIZE_SPLIT_SCRIPT = `
local initialized = redis.call("SET", KEYS[3], ARGV[5], "EX", ARGV[6], "NX")
if not initialized then return 0 end
local legacyCommitted = tonumber(redis.call("GET", KEYS[1]) or "0")
local observedTotal = tonumber(ARGV[1])
local unreportedLegacy = math.max(legacyCommitted - observedTotal, 0)
redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[6])
redis.call("SET", KEYS[2], ARGV[3], "EX", ARGV[6])
redis.call("SET", KEYS[4], unreportedLegacy, "EX", ARGV[6])
redis.call("SET", KEYS[5], ARGV[4], "EX", ARGV[6])
return 1
`;

export const RESERVE_SCOPES_SCRIPT = `
${EXPIRE_RESERVATION_SCRIPT}
local scopes = cjson.decode(ARGV[1])
local now = tonumber(ARGV[2])
local amount = tonumber(ARGV[3])
for index, scope in ipairs(scopes) do
  local total = 0
  local held = 0
  for _, pair in ipairs(scope.pairs) do
    local expired = redis.call("ZRANGEBYSCORE", KEYS[pair[2]], "-inf", now)
    for _, member in ipairs(expired) do
      expireReservation(member, KEYS[pair[1]], KEYS[pair[2]], scope.ttlSeconds, now)
    end
    total = total + tonumber(redis.call("GET", KEYS[pair[1]]) or "0")
    for _, member in ipairs(redis.call("ZRANGE", KEYS[pair[2]], 0, -1)) do
      held = held + reservationHeldAmount(member, KEYS[pair[2]])
    end
  end
  if scope.pending then total = total + tonumber(redis.call("GET", KEYS[scope.pending]) or "0") end
  if total + held + amount > scope.cap then
    if #expiredBilled > 0 then return {-index, total, held, cjson.encode(expiredBilled)} end
    return -index
  end
end
for _, scope in ipairs(scopes) do
  local pair = scope.pairs[scope.writeIndex]
  redis.call("ZADD", KEYS[pair[2]], ARGV[4], ARGV[5])
  redis.call("EXPIRE", KEYS[pair[1]], scope.ttlSeconds)
  redis.call("EXPIRE", KEYS[pair[2]], scope.ttlSeconds)
end
if #expiredBilled > 0 then return {1, 0, 0, cjson.encode(expiredBilled)} end
return 1
`;

export const SETTLE_SCOPES_SCRIPT = `
local scopes = cjson.decode(ARGV[1])
local removed = 0
for _, scope in ipairs(scopes) do
  if redis.call("ZREM", KEYS[scope[2]], ARGV[2]) == 1 then
    redis.call("INCRBY", KEYS[scope[1]], ARGV[3])
    redis.call("EXPIRE", KEYS[scope[1]], scope[3])
    if ARGV[6] == "1" then local directKey, replaced = string.gsub(KEYS[scope[1]], ":committed$", ":direct-anthropic")
      if replaced > 0 then redis.call("INCRBY", directKey, ARGV[3]) redis.call("EXPIRE", directKey, scope[3]) end end
    local lanePrefix = string.match(KEYS[scope[1]], "^(ai%-allowance:%d%d%d%d%-%d%d:.+):committed$")
    if lanePrefix then
      local journalKey = lanePrefix .. ":recent-settled"
      if ARGV[6] ~= "1" then redis.call("ZADD", journalKey, ARGV[4], ARGV[2] .. "|" .. ARGV[3]) redis.call("ZREMRANGEBYSCORE", journalKey, "-inf", ARGV[5]) redis.call("EXPIRE", journalKey, scope[3]) end
      redis.call("SET", journalKey .. "-since", ARGV[4], "EX", scope[3], "NX")
    end
    removed = removed + 1
  end
end
return removed
`;

export const RENEW_HOLD_SCRIPT = `local n=0 for i=1,#KEYS do n=n+redis.call("ZADD",KEYS[i],"XX","CH",ARGV[1],ARGV[2]) end return n`;

export const dailySnapshotScript = (billed: boolean, sourceBilled: boolean): string => `
${EXPIRE_RESERVATION_SCRIPT}
${billed ? `for _, member in ipairs(redis.call("ZRANGEBYSCORE", KEYS[2], "-inf", ${Date.now()})) do
  expireReservation(member, KEYS[1], KEYS[2], ${2 * 86_400}, ${Date.now()})
end` : ""}
local committed = tonumber(redis.call("GET", KEYS[1]) or "0")
local directKey, replaced = string.gsub(KEYS[1], ":committed$", ":direct-anthropic") local direct = replaced > 0 and tonumber(redis.call("GET", directKey) or "0") or 0
local mode = "v1"
${sourceBilled ? `if redis.call("HGET", KEYS[3], "funding") == ARGV[3] and redis.call("HGET", KEYS[3], "unusable") ~= "1" and ${Date.now()} - tonumber(redis.call("HGET", KEYS[3], "fetchedAt") or "0") <= ${BILLED_SNAPSHOT_MAX_AGE_MS} then
  local billed = redis.call("HGET", KEYS[3], "total")
  if billed then committed = tonumber(billed) + direct; mode = "billed" end
end` : ""}
${billed ? `if mode == "v1" and redis.call("EXISTS", (string.gsub(KEYS[1], ":committed$", ":seeded"))) == 0 then return "shadow-uninitialized" end` : ""}
local remaining = tonumber(ARGV[1]) - committed
for _, member in ipairs(redis.call("ZRANGE", KEYS[2], 0, -1)) do
  remaining = remaining - reservationHeldAmount(member, KEYS[2])
end
${billed ? `return {remaining, committed, tonumber(ARGV[1]) - committed - remaining, mode, #expiredBilled == 0 and "[]" or cjson.encode(expiredBilled)}` : "return remaining"}
`;

export const VISIBLE_SNAPSHOT_SCRIPT = `
if redis.call("EXISTS", KEYS[3]) == 0 then return nil end
local visible = redis.call("GET", KEYS[1])
if not visible then return nil end
return tonumber(visible) + tonumber(redis.call("GET", KEYS[2]) or "0")
`;

export const planSnapshotScript = (billed: boolean): string => `
local visible = redis.call("GET", KEYS[1])
local system = redis.call("GET", KEYS[2])
${billed ? `if redis.call("EXISTS", KEYS[4]) == 0 or not visible or not system then return nil end` : ""}
if not visible and not system then return nil end
return tonumber(visible or "0") + tonumber(system or "0") + tonumber(redis.call("GET", KEYS[3]) or "0")
`;
