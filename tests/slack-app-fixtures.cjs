const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const actor = {
  botToken: "test-bot-token",
  installId: "install-a",
  slackTeamId: "T1",
  slackUserId: "U1",
  teamId: "team-a",
  teamAiProviderSettings: {},
  user: { id: 42, email: "person@example.com", displayName: "Person", photoURL: null },
};

function loadTs(relativePath, mocks = {}) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const javascript = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const defaults = {
      "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, assertTaskCountTransition: async () => {}, assertProjectTicketRoom: async () => {}, assertTicketRoom: async () => {} },
      "@/lib/planLimitNotifications": { notifyPlanLimitOwner: async () => {} },
      "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: async () => new Map() },
      "@/lib/flags": { HTPR_6817_SLACK_APP_FLAG: "htpr-6817-slack-app", isFeatureEnabled: async () => false },
      "@/lib/slack/feature": { isSlackAppEnabled: async () => false },
      "@/lib/prisma": { __esModule: true, default: new Proxy({}, { get: () => { throw new Error("Unexpected database access in test"); } }) },
      "@/lib/redis": { getRedis: async () => { throw new Error("Unexpected Redis access in test"); } },
    };
    new Function("require", "module", "exports", javascript)((specifier) => {
      if (specifier in mocks) return mocks[specifier];
      if (Object.hasOwn(defaults, specifier)) return defaults[specifier];
      if (specifier.startsWith("@/")) return load(path.join(root, "src", `${specifier.slice(2)}.ts`));
      if (specifier.startsWith(".")) return load(path.resolve(path.dirname(filename), `${specifier}.ts`));
      if (!specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("src/") && !specifier.startsWith("scripts/") && !path.isAbsolute(specifier)) return require(specifier);
      throw new Error(`Missing module: ${specifier} from ${filename}`);
    }, mod, mod.exports);
    return mod.exports;
  }
  return load(path.join(root, relativePath));
}

function memoryRedis() {
  const strings = new Map();
  const hashes = new Map();
  const expiry = new Map();
  return {
    strings, hashes, expiry,
    async get(key) { return strings.get(key) ?? null; },
    async set(key, value) { strings.set(key, value); },
    async del(key) { strings.delete(key); },
    async hset(key, field, value) {
      if (!hashes.has(key)) hashes.set(key, new Map());
      hashes.get(key).set(field, value);
    },
    async hmget(key, ...fields) { return fields.map((field) => hashes.get(key)?.get(field) ?? null); },
    async expire(key, seconds) { expiry.set(key, seconds); },
    async eval(_script, keyCount, key, field, turn, maxBytes, ttl) {
      if (keyCount !== 1) throw new Error("Expected one history key");
      if (!hashes.has(key)) hashes.set(key, new Map());
      const hash = hashes.get(key);
      const bytes = Buffer.from((hash.get(field) ?? "") + turn);
      let start = Math.max(0, bytes.length - maxBytes);
      while (start < bytes.length && bytes[start] >= 128 && bytes[start] < 192) start++;
      hash.set(field, bytes.subarray(start).toString());
      expiry.set(key, ttl);
      return 1;
    },
  };
}

module.exports = { actor, root, loadTs, memoryRedis };
