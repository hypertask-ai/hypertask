process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict"), test = require("node:test");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { execFileSync } = require("node:child_process");
const gate = import("../.github/scripts/feature-flag-gate.mjs"), codemod = import("../scripts/retire-expired-flags.mjs");
const now = new Date("2026-11-28T12:00:00Z");
const runtime = (keys) => `import { FEATURE_FLAG_DEFINITIONS } from "@/lib/flags/definitions";
const DEFAULT_FEATURE_FLAG_MODE = "OWNER_AND_QA";
const DEFAULT_BUGFIX_FLAG_MODE = "EVERYONE";
export const FEATURE_FLAG_KEYS = FEATURE_FLAG_DEFINITIONS.map(({ key }) => key);
export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n${keys.map((key) => `  "${key}",\n`).join("")}]);
const RETIRED_CLIENT_FEATURE_FLAGS = {\n${keys.map((key) => `  "${key}": true,\n`).join("")}} as const;\n`;
async function fixture(t, count = 3, bad = "", direct = false, runtimeSource = runtime) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retire-flags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let committedAt = "2026-10-01T00:00:00Z";
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: committedAt, GIT_COMMITTER_DATE: committedAt, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const write = (file, source) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), source); };
  const commit = (date = committedAt) => { committedAt = date; git("add", "-A"); git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  git("init", "-q", "--initial-branch=main");
  write(".gitignore", "index.generated.ts\nkeys.generated.ts\n");
  write("src/lib/flags/keys.ts", 'export * from "./keys.generated";\n');
  write("src/lib/flags/definitions.ts", 'import { FLAG_DEFINITIONS } from "./definitions/index.generated";\nexport const FEATURE_FLAG_DEFINITIONS = FLAG_DEFINITIONS;\n');
  write("src/lib/flags/releaseRisk.ts", 'export const RELEASE_RISK_REQUIRED_FROM = "2026-01-01";\nexport const FEATURE_FLAG_RELEASE_RISKS = {};\n');
  write("src/lib/flags.ts", runtimeSource([]));
  const keys = Array.from({ length: count }, (_, i) => `htpr-${100 + i}-fixture`), flagStates = {}, modes = { capturedAt: now.toISOString(), modes: {} };
  for (const [i, key] of [...keys, "htpr-1-other"].entries()) {
    const extra = i === 0 && bad === "risk" ? ', releaseRisk: { risk: "new", reason: "Fixture", highRisk: "access" }' : "";
    write(`src/lib/flags/definitions/${key}.ts`, `export const FLAG_${i} = "${key}";\nexport default { key: FLAG_${i}, description: "Fixture", shippedOn: "2026-10-01", defaultMode: "OWNER_AND_QA"${extra} } as const;\n`);
    flagStates[key] = { keep: i === 0 && bad === "keep", mode: "EVERYONE" };
    modes.modes[key] = i === count ? "OFF" : i === 0 && ["OFF", "OWNER_ONLY", "OWNER_AND_QA"].includes(bad) ? bad : "EVERYONE";
    if (i < count) write(`e2e/smoke/flag-modes/${key}.json`, '{"mode":"EVERYONE"}\n');
  }
  const ui = direct
    ? `import { isFeatureEnabled } from "@/lib/flags";\nimport { ${keys.map((_, i) => `FLAG_${i}`).join(", ")} } from "@/lib/flags/keys";\nexport async function View(userId) {\n  return [${keys.map((_, i) => `await isFeatureEnabled(FLAG_${i}, userId) ? <span /> : null`).join(", ")}];\n}\n`
    : `import { useFlag } from "@/hooks/useFlag";\nimport { ${keys.map((_, i) => `FLAG_${i}`).join(", ")} } from "@/lib/flags/keys";\nexport function View() {\n${keys.map((_, i) => `  const enabled${i} = useFlag(FLAG_${i});\n`).join("")}  return [${keys.map((_, i) => `enabled${i} && <span />`).join(", ")}];\n}\n`;
  write("src/components/View.tsx", ui);
  write("src/prisma/migrations/20260101_init/migration.sql", `INSERT INTO "FeatureFlag" ("key") VALUES ('${keys[0]}');\n`);
  write("e2e/smoke/production-flag-modes.json", JSON.stringify(modes));
  const baseSha = commit();
  git("update-ref", "refs/remotes/origin/production", baseSha);
  const remove = async () => {
    for (const key of keys) {
      fs.unlinkSync(path.join(root, `src/lib/flags/definitions/${key}.ts`));
      if (bad !== "missing-mode") fs.unlinkSync(path.join(root, `e2e/smoke/flag-modes/${key}.json`));
      delete modes.modes[key];
    }
    write("src/lib/flags.ts", runtimeSource(keys));
    write("e2e/smoke/production-flag-modes.json", JSON.stringify(modes));
    const { forceFlagOn } = await gate;
    write("src/components/View.tsx", keys.reduce((source, _, i) => forceFlagOn("src/components/View.tsx", source, `FLAG_${i}`), ui) + (bad === "source" ? "export const unrelated = 1;\n" : ""));
    if (bad !== "no-migration") write("src/prisma/migrations/20261128120000_retire/migration.sql", (bad === "partial-sql" ? keys.slice(1) : keys).map((key) => `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`).join("") + (bad === "sql" ? 'DROP TABLE "User";\n' : ""));
    write("config/fixture.json", '{"generated":true}\n');
  };
  const evaluate = async () => {
    const headSha = commit(), previous = process.cwd();
    process.chdir(root);
    try { return (await gate).evaluate({ title: "HTPR-9773 [FEATURE] retire flags", baseSha, headSha }); }
    finally { process.chdir(previous); }
  };
  return { root, git, write, commit, keys, flagStates, remove, evaluate };
}
for (const [count, bad] of [[1, ""], [1, "no-migration"], [3, ""], [5, ""], [6, ""], [25, ""], [100, ""], [101, ""], [3, "OFF"], [3, "OWNER_ONLY"], [3, "partial-sql"], [3, "no-migration"], [3, "risk"], [3, "source"], [3, "sql"], [3, "missing-mode"]]) {
  test(`exact retirement of ${count} flags: ${bad || "valid"}`, async (t) => {
    const f = await fixture(t, count, bad); await f.remove();
    const result = await f.evaluate();
    assert.equal(result.pass, count <= 100 && (!bad || (count === 1 && bad === "no-migration")), result.reason);
    if (result.pass) assert.match(result.reason, /already on for everyone/);
  });
}
test("codemod dry-run is read-only and its deterministic 25-flag batch passes the gate", async (t) => {
  const f = await fixture(t, 25), { retireExpiredFlags } = await codemod, args = { ...f, now }, before = f.git("status", "--porcelain");
  const summary = await retireExpiredFlags({ ...args, argv: ["--dry-run", "--count", "25"] });
  assert.deepEqual(summary, { eligible: 25, selected: f.keys });
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: ["--dry-run", "--count", "25"] }), summary);
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: ["--dry-run", "--keys", f.keys.join(",")] }), summary);
  assert.equal(fs.existsSync(path.join(f.root, "src/lib/flags/definitions/index.generated.ts")), false);
  assert.equal(f.git("status", "--porcelain"), before);
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: ["--count", "25"] }), summary);
  const result = await f.evaluate(); assert.equal(result.pass, true, result.reason);
});
test("codemod retires a batch with a derived client registry and passes the gate", async (t) => {
  const derived = (keys) => runtime(keys).replace(/const RETIRED_CLIENT_FEATURE_FLAGS = \{[\s\S]*?\} as const;/,
    'const RETIRED_SERVER_ONLY_OR_OFF_KEYS = new Set([]);\nconst RETIRED_CLIENT_FEATURE_FLAGS: Record<string, true> = Object.fromEntries([...RETIRED_FEATURE_FLAG_KEYS].filter((key) => !RETIRED_SERVER_ONLY_OR_OFF_KEYS.has(key)).map((key) => [key, true]));');
  const f = await fixture(t, 3, "", false, derived), { retireExpiredFlags } = await codemod;
  assert.deepEqual(await retireExpiredFlags({ ...f, now, argv: [] }), { eligible: 3, selected: f.keys });
  assert.equal(fs.readFileSync(path.join(f.root, "src/lib/flags.ts"), "utf8"), derived([...f.keys].reverse()));
  const result = await f.evaluate();
  assert.equal(result.pass, true, result.reason);
});
test("direct server checks retire as a read-only dry-run and an exact five-flag cleanup", async (t) => {
  const f = await fixture(t, 5, "", true), { retireExpiredFlags } = await codemod, args = { ...f, now };
  const before = f.git("status", "--porcelain");
  const summary = await retireExpiredFlags({ ...args, argv: ["--dry-run"] });
  assert.deepEqual(summary, { eligible: 5, selected: f.keys });
  assert.equal(f.git("status", "--porcelain"), before);
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: [] }), summary);
  assert.equal(fs.readFileSync(path.join(f.root, "src/components/View.tsx"), "utf8"), `export async function View(userId) {\n  return [${f.keys.map(() => "(<span />)").join(", ")}];\n}\n`);
  const result = await f.evaluate();
  assert.equal(result.pass, true, result.reason);
});

for (const bad of ["OFF", "OWNER_AND_QA", "keep", "risk"]) {
  test(`direct checks cannot bypass ${bad} eligibility protection`, async (t) => {
    const f = await fixture(t, 3, bad, true), { retireExpiredFlags } = await codemod, args = { ...f, now };
    assert.deepEqual((await retireExpiredFlags({ ...args, argv: ["--dry-run"] })).selected, f.keys.slice(1));
    await assert.rejects(retireExpiredFlags({ ...args, argv: ["--dry-run", "--keys", f.keys[0]] }), /not safely eligible/);
  });
}

for (const bad of ["source", "no-migration", "partial-sql", "sql", "OFF", "OWNER_AND_QA", "risk"]) {
  test(`direct-check retirement gate rejects ${bad}`, async (t) => {
    const f = await fixture(t, 3, bad, true);
    await f.remove();
    const result = await f.evaluate();
    assert.equal(result.pass, false, result.reason);
  });
}

test("direct checks with effectful arguments or external consumers remain ineligible", async (t) => {
  const f = await fixture(t, 3, "", true), { retireExpiredFlags } = await codemod;
  f.write("src/lib/effectful.ts", 'import { isFeatureEnabled } from "@/lib/flags";\nimport { FLAG_0 } from "@/lib/flags/keys";\nexport async function read() { return await isFeatureEnabled(FLAG_0, recordAccess()); }\n');
  f.write("src/lib/property.ts", 'import { isFeatureEnabled } from "@/lib/flags";\nimport { FLAG_0 } from "@/lib/flags/keys";\nexport async function read(context) { return await isFeatureEnabled(FLAG_0, context.userId); }\n');
  f.write("tests/external.cjs", 'const key = "htpr-101-fixture";\n');
  assert.deepEqual(await retireExpiredFlags({ ...f, now, argv: ["--dry-run"] }), { eligible: 1, selected: [f.keys[2]] });
});

for (const file of ["tests/complex.cjs", "e2e/smoke/example.spec.ts", "e2e/smoke/spec.ts", "scripts/example.mjs", "scripts/check.mjs", ".github/check.mjs", "eslint-local-rules/check.js", "config.js"]) {
  test(`automatic selection skips external consumers: ${file}`, async (t) => {
    const f = await fixture(t, 3), { retireExpiredFlags } = await codemod, args = { ...f, now }, explicit = ["--dry-run", "--keys", f.keys[0]];
    f.write(file, `const key = "${f.keys[0]}";\nconst identifier = "FLAG_1";\n`);
    assert.deepEqual((await retireExpiredFlags({ ...args, argv: ["--dry-run", "--count", "3"] })).selected, [f.keys[2]]);
    await assert.rejects(retireExpiredFlags({ ...args, argv: explicit }), /not safely eligible/);
    assert.deepEqual((await retireExpiredFlags({ ...args, argv: [...explicit, "--allow-manual-consumers"] })).selected, [f.keys[0]]);
  });
}
for (const bad of ["OFF", "OWNER_ONLY", "risk", "keep"]) {
  test(`codemod excludes ${bad} flags even with explicit keys`, async (t) => {
    const f = await fixture(t, 3, bad), { retireExpiredFlags } = await codemod, args = { ...f, now };
    assert.deepEqual((await retireExpiredFlags({ ...args, argv: ["--dry-run"] })).selected, f.keys.slice(1));
    await assert.rejects(retireExpiredFlags({ ...args, argv: ["--dry-run", "--keys", f.keys[0]] }), /not safely eligible/);
  });
}
test("persisted keep state is required, loaded from JSON or authenticated API, and fails closed", async (t) => {
  const f = await fixture(t, 1, "keep"), { retireExpiredFlags } = await codemod, args = { root: f.root, now, env: {}, argv: ["--dry-run"] };
  await assert.rejects(retireExpiredFlags(args), /--flag-states|AGENT_TOKEN/);
  const flags = Object.entries(f.flagStates).map(([key, state]) => ({ key, ...state }));
  for (const keep of [true, false]) for (const flagStates of [f.flagStates, flags, { flags }]) {
    f.flagStates[f.keys[0]].keep = flags[0].keep = keep;
    f.write("docs/admin-flags.json", JSON.stringify(flagStates));
    assert.equal((await retireExpiredFlags({ ...args, argv: [...args.argv, "--flag-states", "docs/admin-flags.json"] })).eligible, Number(!keep));
  }
  const agentJwt = `h.${Buffer.from(JSON.stringify({ agentId: "agent-1" })).toString("base64url")}.s`, humanJwt = `h.${Buffer.from(JSON.stringify({ userId: "user-1" })).toString("base64url")}.s`;
  for (const [env, endpoint] of [[{ AGENT_TOKEN: "tok" }, "mcp"], [{ AGENT_TOKEN: "tok", HYPERTASKS_JWT_TOKEN: humanJwt }, "mcp"], [{ HYPERTASKS_JWT_TOKEN: agentJwt }, "mcp"], [{ HYPERTASKS_JWT_TOKEN: "tok" }, "admin"], [{ HYPERTASKS_JWT_TOKEN: humanJwt }, "admin"]]) {
    const fetchImpl = async (url, options) => {
      assert.equal(url, `https://app.hypertask.ai/api/${endpoint}/flags`); assert.equal(options.headers.Authorization, `Bearer ${env.AGENT_TOKEN || env.HYPERTASKS_JWT_TOKEN}`);
      assert.equal(options.redirect, "error"); assert.ok(options.signal instanceof AbortSignal);
      return { ok: true, json: async () => ({ flags }) };
    };
    assert.equal((await retireExpiredFlags({ ...args, env, fetchImpl })).eligible, 1);
  }
  await assert.rejects(retireExpiredFlags({ ...args, env: { AGENT_TOKEN: "tok" }, fetchImpl: async () => ({ ok: false, status: 403 }) }), /403/);
  for (const state of [undefined, {}, { keep: null }, { keep: "false" }, { keep: false }, { keep: false, mode: null }, { keep: false, mode: "OFF" }, { keep: false, mode: "OWNER_ONLY" }, { keep: false, mode: "EVERYONE" }]) {
    const flagStates = state === undefined ? {} : { [f.keys[0]]: state }, expected = Number(state?.keep === false && state.mode === "EVERYONE");
    assert.equal((await retireExpiredFlags({ ...args, flagStates })).eligible, expected);
    if (!expected) await assert.rejects(retireExpiredFlags({ ...args, flagStates, argv: [...args.argv, "--keys", f.keys[0]] }), /not safely eligible/);
  }
});
for (const [kind, defaultMode, date, eligible, snapshot] of [["feature", "OWNER_AND_QA", "2026-11-25", false], ["bugfix", "OWNER_AND_QA", "2026-11-20", true], ["feature", "OWNER_AND_QA", "2026-11-20", false], ["feature", "EVERYONE", "2026-11-25", false], ["feature", "OWNER_AND_QA", "2026-11-25", false, true]]) {
  test(`release window: ${kind} ${defaultMode} ${date} snapshot=${Boolean(snapshot)}`, async (t) => {
    const f = await fixture(t, 1), { retireExpiredFlags } = await codemod, args = { ...f, now }, definition = `src/lib/flags/definitions/${f.keys[0]}.ts`;
    f.write(definition, fs.readFileSync(path.join(f.root, definition), "utf8").replace('defaultMode: "OWNER_AND_QA"', `kind: "${kind}", defaultMode: "${defaultMode}"`));
    const modeFile = snapshot ? "e2e/smoke/production-flag-modes.json" : `e2e/smoke/flag-modes/${f.keys[0]}.json`, source = fs.readFileSync(path.join(f.root, modeFile), "utf8");
    f.write(modeFile, source.replace('"EVERYONE"', '"OWNER_AND_QA"')); f.commit("2026-11-01T00:00:00Z");
    f.write(modeFile, source); f.commit(`${date}T00:00:00Z`);
    assert.equal((await retireExpiredFlags({ ...args, argv: ["--dry-run"] })).eligible, Number(eligible));
    if (!eligible) await assert.rejects(retireExpiredFlags({ ...args, argv: ["--dry-run", "--keys", f.keys[0]] }), /not safely eligible/);
  });
}
test("missing promotion history only permits old default-Everyone flags", async (t) => {
  const f = await fixture(t, 1), { retireExpiredFlags } = await codemod, key = "htpr-999-new";
  fs.unlinkSync(path.join(f.root, `src/lib/flags/definitions/${f.keys[0]}.ts`)); f.write("e2e/smoke/production-flag-modes.json", JSON.stringify({ modes: { [key]: "EVERYONE" } }));
  for (const [defaultMode, shippedOn, eligible] of [["OWNER_AND_QA", "2026-10-01", 0], ["OWNER_ONLY", "2026-10-01", 0], ["OFF", "2026-10-01", 0], ["EVERYONE", "2026-11-25", 0], ["EVERYONE", "2026-10-01", 1]]) {
    f.write(`src/lib/flags/definitions/${key}.ts`, `export const FLAG_0 = "${key}";\nexport default { key: FLAG_0, description: "Fixture", shippedOn: "${shippedOn}", defaultMode: "${defaultMode}" } as const;\n`);
    assert.equal((await retireExpiredFlags({ ...f, now, flagStates: { [key]: { keep: false, mode: "EVERYONE" } }, argv: ["--dry-run"] })).eligible, eligible);
  }
});
test("explicit release dates override persisted dates and are accepted from JSON", async (t) => {
  const f = await fixture(t, 1), { retireExpiredFlags } = await codemod, args = { ...f, now };
  for (const [releasedAt, eligible] of [[null, 0], ["invalid", 0], ["2026-11-25", 0], ["2026-10-01", 1]]) {
    f.flagStates[f.keys[0]].releasedAt = releasedAt;
    assert.equal((await retireExpiredFlags({ ...args, argv: ["--dry-run"] })).eligible, eligible);
    f.flagStates[f.keys[0]].releasedAt = eligible ? null : "2026-10-01";
    const releasedAtByKey = { [f.keys[0]]: releasedAt };
    assert.equal((await retireExpiredFlags({ ...args, releasedAtByKey, argv: ["--dry-run"] })).eligible, eligible);
    f.write("docs/releases.json", JSON.stringify(releasedAtByKey));
    assert.equal((await retireExpiredFlags({ ...args, argv: ["--dry-run", "--released-at", "docs/releases.json"] })).eligible, eligible);
  }
});
test("codemod uses an inclusive fourteen-day release window and rejects oversized batches", async (t) => {
  const f = await fixture(t, 3), { retireExpiredFlags } = await codemod;
  for (const [date, eligible] of [["2026-10-14T23:59:59.999Z", 0], ["2026-10-15T00:00:00Z", 3]]) assert.equal((await retireExpiredFlags({ ...f, now: new Date(date), argv: ["--dry-run"] })).eligible, eligible);
  await assert.rejects(retireExpiredFlags({ ...f, now, argv: ["--dry-run", "--count", "26"] }), /1\.\.25/);
  await assert.rejects(retireExpiredFlags({ ...f, now, argv: ["--dry-run", "--keys", Array.from({ length: 26 }, (_, i) => `htpr-${100 + i}-fixture`).join(",")] }), /1\.\.25/);
});
