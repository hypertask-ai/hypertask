const test = require("node:test"), assert = require("node:assert/strict"), ai = require("ai");
const { stubFlags } = require("./helpers/flags.cjs"), { loadModule } = require("./helpers/loadModule.cjs");
const TEAM = "htpr-10377-team", CAP_USD = 5, CAP_MICRO_USD = 5_000_000, MANAGED_KEY = "vck_fixture_managed_10377", PLATFORM_ANTHROPIC_KEY = "sk-ant-platform-10377", JOURNAL_OLD_ENOUGH_MS = 26 * 60 * 1000;
let billedEnabled = false, gatewayFunding, gatewayState; const client = fakeRedis();
const originalFetch = global.fetch, originalEnv = Object.fromEntries(["NODE_ENV", "VERCEL_ENV", "AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_MONTHLY_CREDIT_USD"].map((key) => [key, process.env[key]]));
function installFetch() { global.fetch = async (url) => {
    const value = String(url); if (value.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "test/model", pricing: { input: "0", output: "0.00005" } }, { id: "anthropic/claude-sonnet-5.5", pricing: { input: "0.000003", output: "0.000015" } }] }));
    if (!value.includes("/report?")) throw new Error(`Unexpected fetch ${value}`); gatewayState.reportCalls += 1;
    const query = new URL(value).searchParams, isDay = query.get("start_date") === query.get("end_date"), total = isDay ? gatewayState.daySpendUsd : gatewayState.monthSpendUsd;
    const results = total === 0 && gatewayState.systemSpendUsd === 0 ? [] : [{ tag: query.get("tags"), total_cost: total }, ...(gatewayState.systemSpendUsd > 0 && !isDay ? [{ tag: "included-with-hypertask", total_cost: gatewayState.systemSpendUsd }] : [])];
    return new Response(JSON.stringify({ results }));
  }; }
function fakeRedis() { const values = new Map(), hashes = new Map(), sorted = new Map(), h = (k) => (hashes.has(k) || hashes.set(k, new Map()), hashes.get(k)), z = (k) => (sorted.has(k) || sorted.set(k, new Map()), sorted.get(k)), n = (k) => Number(values.get(k) ?? 0);
  const zrange = (k) => [...z(k)].sort(([a, x], [b, y]) => x - y || a.localeCompare(b)).map(([m]) => m);
  const amountOf = (m, k) => { const x = /^[^|]+\|(.+)\|\d+$/.exec(m); return x ? Number(JSON.parse(x[1]).find((s) => s[1] === k)?.[3] ?? m.split("|").at(-1)) : Number(m.split("|").at(-1)); };
  const held = (k) => zrange(k).reduce((s, m) => s + amountOf(m, k), 0);
  const mark = (c, amt, m, now, expired, call, addJournal = true) => { values.set(c, String(n(c) + amt)); const j = (/^(ai-allowance:\d{4}-\d{2}:.+):committed$/.exec(c) ?? [])[1]; if (j) { if (addJournal) z(j + ":recent-settled").set(m, Number(now)); if (!values.has(j + ":recent-settled-since")) values.set(j + ":recent-settled-since", String(now)); } if (call) expired.push(call); };
  const expire = (c, r, expired, now) => { for (const [m, score] of [...z(r)]) { if (score > now) continue; const x = /^[^|]+\|(.+)\|\d+$/.exec(m); if (x) { for (const s of JSON.parse(x[1])) if (z(s[1]).delete(m)) mark(s[0], Number(s[3] ?? m.split("|").at(-1)), m, now, expired, s[4]); } else if (z(r).delete(m)) mark(c, Number(m.split("|").at(-1)), m, now, expired); } };
  const client = {
    get: async (k) => values.get(k) ?? null,
    set: async (k, v, ...o) => { if (o.map(String).includes("NX") && values.has(k)) return null; values.set(k, String(v)); return "OK"; },
    mset: async (...p) => { for (let i = 0; i < p.length; i += 2) values.set(p[i], String(p[i + 1])); return "OK"; },
    del: async (...ks) => ks.reduce((s, k) => s + Number(values.delete(k) || hashes.delete(k) || sorted.delete(k)), 0), exists: async (k) => Number(values.has(k) || hashes.has(k) || sorted.has(k)),
    expire: async (k) => Number(values.has(k) || hashes.has(k) || sorted.has(k)), incrby: async (k, d) => { const v = n(k) + Number(d); values.set(k, String(v)); return v; },
    hgetall: async (k) => Object.fromEntries(hashes.get(k) ?? []), flushall: async () => { values.clear(); hashes.clear(); sorted.clear(); return "OK"; },
    eval: async (script, count, ...all) => {
      const keys = all.slice(0, count), args = all.slice(count).map(String), now = Date.now();
      if (script.includes("local remaining =")) { const expired = []; if (script.includes('redis.call("ZRANGEBYSCORE", KEYS[2]')) expire(keys[0], keys[1], expired, now);
        let committed = n(keys[0]), mode = "v1";
        if (keys.length === 3 && h(keys[2]).get("funding") === args[2] && h(keys[2]).get("unusable") !== "1" && now - Number(h(keys[2]).get("fetchedAt") ?? 0) <= 900_000 && h(keys[2]).has("total")) { committed = Number(h(keys[2]).get("total")) + (script.includes(":direct-anthropic") ? n(keys[0].replace(/:committed$/, ":direct-anthropic")) : 0); mode = "billed"; }
        if (script.includes('return "shadow-uninitialized"') && mode === "v1" && !values.has(keys[0].replace(/:committed$/, ":seeded"))) return "shadow-uninitialized";
        const hold = held(keys[1]), remaining = Number(args[0]) - committed - hold;
        if (script.includes(", mode,")) return [remaining, committed, hold, mode, JSON.stringify(expired)];
        return args[1] === "1" ? [remaining, committed, hold] : remaining;
      }
      if (script.includes("local details = {}")) {
        const scopes = JSON.parse(args[0]), details = [], expired = [], directOn = script.includes(":direct-anthropic"); let refused = 0;
        for (const s of scopes) { if (now >= s.endsAt) return "period-rolled"; const saved = Object.fromEntries(h(s.source.key)); const billed = s.source.mode === "billed" && saved.funding === s.source.funding && saved.unusable !== "1" && now - Number(saved.fetchedAt ?? 0) <= 900_000 && saved[s.field] !== undefined; if ((!billed || s.reason !== "month") && !values.has(s.seedKey)) return "shadow-uninitialized"; }
        for (const [i, s] of scopes.entries()) {
          let total = s.pending ? n(keys[s.pending - 1]) : 0, direct = 0, holds = 0;
          for (const [c, r] of s.pairs) { expire(keys[c - 1], keys[r - 1], expired, now); total += n(keys[c - 1]); if (directOn) { const dk = keys[c - 1].replace(/:committed$/, ":direct-anthropic"); if (dk !== keys[c - 1]) direct += n(dk); } holds += held(keys[r - 1]); }
          const saved = Object.fromEntries(h(s.source.key)); let mode = "v1";
          if (s.source.mode === "billed" && saved.funding === s.source.funding && saved.unusable !== "1" && now - Number(saved.fetchedAt ?? 0) <= 900_000 && saved[s.field] !== undefined) { total = Number(saved[s.field]) + (directOn ? direct : 0); mode = "billed"; }
          details.push({ scope: s.source.key, mode, billed: total, holds, requested: Number(args[2]), cap: s.cap });
          if (total + holds + Number(args[2]) > s.cap && !refused) refused = -i - 1;
        }
        if (!refused) for (const s of scopes) z(keys[s.pairs[s.writeIndex - 1][1] - 1]).set(args[4], Number(args[3]));
        for (const s of scopes) { values.set(`${s.source.key}:actor`, args[7]); if (s.reason === "demo") z(args[5]).set(args[8], now); }
        z(args[5]).set(args[6], now);
        return [refused || 1, JSON.stringify(details), JSON.stringify(expired)];
      }
      if (script.includes("if total + held + amount > scope.cap")) { const scopes = JSON.parse(args[0]), expired = [];
        for (const [i, s] of scopes.entries()) { for (const [, r] of s.pairs) expire(keys[0], keys[r - 1], expired, now); const total = s.pairs.reduce((sum, [c]) => sum + n(keys[c - 1]), 0) + (s.pending ? n(keys[s.pending - 1]) : 0), hold = s.pairs.reduce((sum, [, r]) => sum + held(keys[r - 1]), 0); if (total + hold + Number(args[2]) > s.cap) return expired.length ? [-i - 1, total, hold, JSON.stringify(expired)] : args[5] === "1" ? [-i - 1, total, hold] : -i - 1; }
        for (const s of scopes) z(keys[s.pairs[s.writeIndex - 1][1] - 1]).set(args[4], Number(args[3]));
        return expired.length ? [1, 0, 0, JSON.stringify(expired)] : 1;
      }
      if (script.includes("local scopes = cjson.decode(ARGV[1])")) {
        const scopes = JSON.parse(args[0]), directOn = script.includes(":direct-anthropic") && args[5] === "1"; let removed = 0;
        for (const [c, r] of scopes) if (z(keys[r - 1]).delete(args[1])) { mark(keys[c - 1], Number(args[2]), args[1], args[3], [], null, !directOn); if (directOn) { const dk = keys[c - 1].replace(/:committed$/, ":direct-anthropic"); if (dk !== keys[c - 1]) values.set(dk, String(n(dk) + Number(args[2]))); } removed++; }
        return removed;
      }
      if (script.includes("local requested =")) {
        const expired = []; expire(keys[0], keys[1], expired, now);
        const total = n(keys[0]) + (args[6] === "1" ? n(keys[2]) : 0), hold = held(keys[1]);
        if (total + hold + Number(args[1]) > Number(args[2])) return expired.length ? [0, total, hold, JSON.stringify(expired)] : args[7] === "1" ? [0, total, hold] : 0;
        z(keys[1]).set(args[4], Number(args[3]));
        return expired.length ? [1, total, hold, JSON.stringify(expired)] : 1;
      }
      if (script.includes('local removed = redis.call("ZREM"')) { if (!z(keys[1]).delete(args[0])) return 0;
        const directOn = script.includes(":direct-anthropic") && args[5] === "1";
        mark(keys[0], Number(args[1]), args[0], args[3], [], null, !directOn);
        if (directOn) { const dk = keys[0].replace(/:committed$/, ":direct-anthropic"); if (dk !== keys[0]) values.set(dk, String(n(dk) + Number(args[1]))); }
        return 1;
      }
      if (script.includes("local resynced =")) {
        if (!values.has(keys[2])) values.set(keys[2], args[4]);
        let recent = 0; for (const [m, score] of [...z(keys[1])]) { if (score <= Number(args[1])) z(keys[1]).delete(m); else recent += Number(m.split("|").at(-1)); }
        const committed = n(keys[0]), dk = keys[0].replace(/:committed$/, ":direct-anthropic"), direct = script.includes(":direct-anthropic") && dk !== keys[0] ? n(dk) : 0;
        const observed = Math.max(Number(args[0]) - (keys[3] ? n(keys[3]) : 0), 0) + direct;
        const next = Number(values.get(keys[2])) <= Number(args[2]) ? Math.max(observed, Math.min(committed, observed + recent)) : Math.max(observed, committed);
        values.set(keys[0], String(next)); return committed - next;
      }
      if (script.includes('local funding = redis.call("HGET"')) {
        if (values.get(keys[1]) !== args[0]) return 0;
        const saved = h(keys[0]); if ((saved.get("revision") ?? "0") !== args[1]) return 0; if (saved.get("unusable") === "1") return -1; if (saved.has("funding") && saved.get("funding") !== args[2]) { saved.set("unusable", "1"); return -1; }
        saved.set("funding", args[2]); saved.set("visible", args[3]); saved.set("system", args[4]); saved.set("total", args[5]); saved.set("fetchedAt", args[6]); saved.set("revision", String(Number(args[1]) + 1)); return 1;
      }
      if (script.includes('if not redis.call("SET", KEYS[2]')) { if (values.has(keys[1])) return 0; values.set(keys[1], "1");
        if (args[2] === "1") { if (!values.has(keys[0])) values.set(keys[0], args[0]); } else values.set(keys[0], String(n(keys[0]) + Number(args[0])));
        return 1;
      }
      if (script.includes("local initialized =")) { if (values.has(keys[2])) return 0;
        values.set(keys[2], args[4]); values.set(keys[3], String(Math.max(n(keys[0]) - Number(args[0]), 0))); values.set(keys[0], args[1]); values.set(keys[1], args[2]); values.set(keys[4], args[3]); return 1;
      }
      if (script.includes("local previousSystem =")) {
        const prev = n(keys[3]), delta = Math.max(Number(args[0]) - prev, 0), pending = n(keys[2]), fromPending = Math.min(pending, delta), fromVisible = Math.min(n(keys[0]), delta - fromPending);
        values.set(keys[2], String(pending - fromPending)); values.set(keys[0], String(n(keys[0]) - fromVisible)); values.set(keys[1], String(n(keys[1]) + fromPending + fromVisible)); values.set(keys[3], args[0]); if (args[2] === "1") values.set(keys[4], "1"); return fromPending + fromVisible;
      }
      if (script.includes('redis.call("DEL"')) return values.get(keys[0]) === args[0] ? Number(values.delete(keys[0])) : 0;
      throw new Error(`Unsupported fake Redis script: ${script.slice(0, 80)}`);
    },
  };
  return client;
}
const allowanceFlags = stubFlags({ "htpr-7692-allowance-drift-check": false, "htpr-7692-billed-cost": () => billedEnabled });
const sharedAllowance = loadModule("src/app/api/ai/_lib/sharedAllowance.ts", { "@/lib/redis": { getRedis: async () => client }, "@/lib/flags": allowanceFlags, "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => gatewayFunding }, "@/lib/errors/reportError": { reportError: async () => {} } });
const policyLib = loadModule("src/lib/aiAllowancePolicy.ts"), { aiAllowancePeriod } = policyLib;
const catalog = loadModule("src/lib/aiModelOptions.ts"), providers = loadModule("src/lib/aiProviders.ts"), fallbackLib = loadModule("src/app/api/ai/chat/stream/modelFallback.ts"), forcedTeamKey = loadModule("src/lib/ai/forcedTeamKey.ts"), autoModel = loadModule("src/app/api/ai/_lib/autoModel.ts"), usageClassification = loadModule("src/lib/aiUsageClassification.ts"), customEndpoint = loadModule("src/lib/ai/customEndpoint.ts");
const monthPrefix = (teamId = TEAM) => `ai-allowance:${aiAllowancePeriod().key}:${teamId}`;
async function resetTeam(teamId = TEAM) {
  await client.flushall(); sharedAllowance.resetGatewayPricingCacheForTests(); billedEnabled = false;
  const prefix = monthPrefix(teamId); gatewayFunding = { source: "managed", apiKey: MANAGED_KEY, managedKeyId: "managed-row-10377", managedKeyUpdatedAt: "2026-10-01T00:00:00Z" }; gatewayState = { reportCalls: 0, monthSpendUsd: 0, daySpendUsd: 0, systemSpendUsd: 0 };
  await client.mset(`${prefix}:system-split-v1`, String(Date.now()), `${prefix}:legacy-reconcile-complete`, "1", `${prefix}:committed`, "0", `${prefix}:system:committed`, "0");
}
const directParams = (teamId = TEAM, maxOutputTokens = 1) => ({ prompt: [], maxOutputTokens, providerOptions: { gateway: { tags: [`team:${teamId}`, "user:985"] } } });
const allowanceMiddleware = (extra = {}) => sharedAllowance.createSharedAllowanceMiddleware({ allowanceUsd: CAP_USD, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", modelSlug: "test/model", isDirectAnthropic: () => true, ...extra });
function generate(middleware, { teamId = TEAM, tokens = 1, maxOutputTokens = 1, doGenerate } = {}) {
  return middleware.wrapGenerate({ params: directParams(teamId, maxOutputTokens), model: {}, doStream: async () => { throw new Error("unused"); }, doGenerate: doGenerate ?? (async () => ({ content: [], usage: { inputTokens: { total: 0 }, outputTokens: { total: tokens } } })) });
}
test.before(async () => { installFetch(); });
test.after(async () => {
  global.fetch = originalFetch; for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});
test("direct-Anthropic ledger survives $0 Gateway resync and plan overcount reclaim", async () => {
  await resetTeam(); const prefix = monthPrefix(), mw = allowanceMiddleware();
  for (let call = 0; call < 5; call += 1) await generate(mw, { tokens: 20_000 }); assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD)); assert.equal(await client.get(`${prefix}:direct-anthropic`), String(CAP_MICRO_USD));
  await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS)); await client.del(`${prefix}:recent-settled`); gatewayState.monthSpendUsd = 0;
  await assert.rejects(generate(mw, { tokens: 1 }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError); assert.equal(gatewayState.reportCalls, 1); assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD));
  await resetTeam(); const policy = { mode: "plan", monthlyUsd: CAP_USD, dailyUsd: null, demoGlobal: false }, reserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985 });
  await sharedAllowance.settlePlanAllowance(await reserve(2), 2, "finish", true);
  await client.set(`${prefix}:committed`, String(CAP_MICRO_USD)); await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS)); await client.set(`${prefix}:system:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS));
  gatewayState.monthSpendUsd = 1; const admitted = await reserve(0.5); assert.equal(gatewayState.reportCalls, 2); assert.equal(await client.get(`${prefix}:committed`), "3000000");
  await sharedAllowance.settlePlanAllowance(admitted, 0.5, "finish", true); await assert.rejects(reserve(1.6), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month");
});
test("billed monthly and daily caps, snapshots and clamping include direct-Anthropic spend", async () => {
  await resetTeam(); billedEnabled = true; const monthly = { mode: "plan", monthlyUsd: 1, dailyUsd: null, demoGlobal: false };
  const mw = allowanceMiddleware({ allowanceUsd: 1, resolvePolicy: async () => monthly }); gatewayState.monthSpendUsd = 0; await generate(mw, { tokens: 18_000 });
  const funding = await sharedAllowance.resolveBilledFunding({ teamId: TEAM, gatewayApiKey: MANAGED_KEY, fundingSource: "managed" });
  const source = await sharedAllowance.effectiveAccountingSource({ teamId: TEAM, kind: "month", period: aiAllowancePeriod().key, funding }); assert.equal(source.mode, "billed"); assert.equal(source.total, 900_000);
  const snapshot = await sharedAllowance.teamAllowanceSnapshot(TEAM, 1, monthly, { userId: 985, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", billed: true }); assert.equal(snapshot.usedUsd, 0.9);
  const monthlyReserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy: monthly, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985, billed: true });
  await assert.rejects(monthlyReserve(0.2), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month"); await sharedAllowance.settlePlanAllowance(await monthlyReserve(0.05), 0, "finish", true);
  await resetTeam(); billedEnabled = true; const daily = { mode: "plan", monthlyUsd: 1, dailyUsd: 0.25, demoGlobal: false };
  const dailyReserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy: daily, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985, billed: true });
  await sharedAllowance.settlePlanAllowance(await dailyReserve(0.05), 0.24, "finish", true);
  const dayFunding = await sharedAllowance.resolveBilledFunding({ teamId: TEAM, gatewayApiKey: MANAGED_KEY, fundingSource: "managed" }), daySource = await sharedAllowance.effectiveAccountingSource({ teamId: TEAM, kind: "day", period: aiAllowancePeriod().endDate, funding: dayFunding });
  assert.equal(daySource.mode, "billed"); assert.equal(daySource.total, 240_000); await assert.rejects(dailyReserve(0.02), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day");
  let generated = 0; const dailyMw = allowanceMiddleware({ allowanceUsd: 1, resolvePolicy: async () => daily });
  await assert.rejects(generate(dailyMw, { maxOutputTokens: 16_000, doGenerate: async () => { generated += 1; return { content: [], usage: { inputTokens: { total: 0 }, outputTokens: { total: 1 } } }; } }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day"); assert.equal(generated, 0);
});
function fakeSdk(provider, onGenerate) {
  return ({ apiKey }) => { const make = (modelId, modelProvider = provider) => ({ specificationVersion: "v4", provider: modelProvider, modelId, supportedUrls: {}, doGenerate: (args) => onGenerate(modelProvider, apiKey, modelId, args), doStream: async () => { throw new Error("unused"); } }); const model = (modelId) => make(modelId); return Object.assign(model, { chat: model, imageModel: (modelId) => make(modelId, `${provider}-image`), tools: { webSearch_20250305: () => ({}), webSearch: () => ({}) } }); };
}
const modelFlags = stubFlags({ "htpr-8049-always-use-this-key": false, "htpr-9861-internal-comp-anthropic-first": false, "htpr-7732-baseten-byok": false });
const prismaStub = { team: { findUnique: async () => ({ id: "no-gw-team", aiProviderSettings: {}, compedUntil: null, compedPlan: null }) }, teamByokApiKey: { findFirst: async () => null, findUnique: async () => null }, agentByokApiKey: { findUnique: async () => null }, aiUsage: { aggregate: async () => ({ _sum: { costUsd: 0 } }), create: async ({ data }) => data } };
const coreStubs = { ai, "@/lib/prisma": { default: prismaStub }, "@/lib/flags": modelFlags, "@/lib/ai/forcedTeamKey": forcedTeamKey, "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers, "@/lib/ai/customEndpoint": customEndpoint, "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false }, "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) } };
function loadStack({ monthlyUsd, onGenerate, pending }) {
  const planGate = { backgroundClaudeModelEnabled: async () => false, haiku55ModelEnabled: async () => true, storePlanIdForProject: async () => "Pro" };
  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", { ...coreStubs, "@ai-sdk/anthropic": { createAnthropic: fakeSdk("anthropic", onGenerate) }, "@ai-sdk/openai": { createOpenAI: fakeSdk("openai", onGenerate) }, "@openrouter/ai-sdk-provider": { createOpenRouter: fakeSdk("openrouter", onGenerate) }, ai: { ...ai, createGateway: fakeSdk("gateway", onGenerate) }, "@/lib/redis": { getRedis: async () => client }, "@/lib/errors/reportError": { reportError: async () => {} } });
  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", { ...coreStubs, "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } }, "@vercel/functions": { waitUntil: (promise) => pending.push(promise) }, "./aiUsage": { logAiUsage: async () => {} }, "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) }, "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} }, "@/lib/errors/reportError": { reportError: async () => {} }, "@/app/api/ai/_lib/aiFunding": aiFunding, "@/app/api/ai/_lib/sharedAllowance": sharedAllowance, "@/app/api/ai/_lib/teamProviderGuard": { createTeamProviderGuardMiddleware: () => ({ specificationVersion: "v4" }) }, "./planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "plan", monthlyUsd, dailyUsd: null, demoGlobal: false }), freeAutomaticAiLimitsEnabled: async () => false }, "@/lib/aiAllowancePolicy": policyLib, "@/lib/aiUsageClassification": usageClassification, "@/app/api/ai/_lib/planGate": planGate });
  return { aiFunding, modelProvider, planGate };
}
const directAnthropicOk = (provider, modelId, tokens = 80_000) => ({ content: [{ type: "text", text: `ok:${provider}:${modelId}` }], usage: { inputTokens: { total: 0 }, outputTokens: { total: tokens } }, finishReason: { unified: "stop" } });
test("no-gateway-key direct Anthropic calls infer funding source and enforce caps without Gateway HTTP", async () => {
  await resetTeam("no-gw-team"); gatewayFunding = undefined; Object.assign(process.env, { NODE_ENV: "production", VERCEL_ENV: "production", ANTHROPIC_API_KEY: PLATFORM_ANTHROPIC_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: "200" }); delete process.env.AI_GATEWAY_API_KEY;
  const providerCalls = [], pending = [];
  const { aiFunding, modelProvider, planGate } = loadStack({ monthlyUsd: 0.05, pending, onGenerate: async (provider, apiKey, modelId, params) => { providerCalls.push({ provider, apiKey, modelId, params }); return directAnthropicOk(provider, modelId); } });
  const byokKeys = loadModule("src/app/api/ai/_lib/byokKeys.ts", { ...coreStubs, "@/app/api/ai/_lib/modelProvider": modelProvider, "@/app/api/ai/_lib/autoModel": autoModel, "@/app/api/ai/_lib/aiFunding": aiFunding, "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" }, "@/app/api/ai/_lib/planGate": planGate, "@/app/api/ai/chat/stream/modelFallback": fallbackLib });
  const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true), credential = await byokKeys.getByokOrTeamGatewayApiKeyForModelOption(haikuPick, [], { trustedTeamId: "no-gw-team", userId: 985 });
  assert.equal(aiFunding.isPlatformAnthropicCredential(credential), true); assert.equal(credential.fallbackGatewayApiKey, undefined); assert.equal(credential.gatewayFundingSource, "managed");
  const model = modelProvider.resolveAiModel(haikuPick.source, haikuPick.model, credential, haikuPick), providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", { teamId: "no-gw-team", projectId: 15, userId: 985 });
  const first = await model.doGenerate({ prompt: [], providerOptions }); assert.match(first.content[0].text, /^ok:anthropic:/); assert.equal(providerCalls.length, 1); assert.equal(gatewayState.reportCalls, 0);
  await assert.rejects(model.doGenerate({ prompt: [], providerOptions }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError); assert.equal(providerCalls.length, 1); assert.equal(gatewayState.reportCalls, 0); await Promise.all(pending);
});
test("direct Anthropic fallback to Gateway does not credit direct-Anthropic spend ledger", async () => {
  await resetTeam("fallback-team"); Object.assign(process.env, { NODE_ENV: "production", VERCEL_ENV: "production", ANTHROPIC_API_KEY: PLATFORM_ANTHROPIC_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: "200" });
  const pending = [], { modelProvider } = loadStack({ monthlyUsd: 5, pending, onGenerate: async (provider, apiKey, modelId) => { if (provider === "anthropic") throw Object.assign(new Error("Anthropic 529 overloaded"), { statusCode: 529 }); return directAnthropicOk(provider, modelId, 20_000); } });
  modelProvider.registerManagedGatewayKey(MANAGED_KEY); const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true);
  const model = modelProvider.resolveAiModel(haikuPick.source, haikuPick.model, { kind: "platform-anthropic", apiKey: PLATFORM_ANTHROPIC_KEY, fallbackGatewayApiKey: MANAGED_KEY, gatewayFundingSource: "managed", anthropicSpentUsd: 0, anthropicLimitUsd: 200, month: aiAllowancePeriod().key }, haikuPick);
  const providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", { teamId: "fallback-team", projectId: 15, userId: 985 }), result = await model.doGenerate({ prompt: [], providerOptions }); assert.match(result.content[0].text, /^ok:gateway:/);
  const prefix = monthPrefix("fallback-team"); assert.equal(await client.get(`${prefix}:direct-anthropic`), null); assert.equal(await client.get(`${prefix}:committed`), "10000"); await Promise.all(pending);
});
