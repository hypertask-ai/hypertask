const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const {
  MemoryScriptRunKeyStore,
  ScriptRunKeyConflictError,
  ScriptRunKeyError,
  ScriptRunKeyLedger,
  deriveScriptCallIdempotencyKey,
  hashCodeModeScript,
  idempotencyHeadersForInvocation,
  idempotencyKeyForInvocation,
  normalizeScriptRunKey,
} = loadModule("src/lib/mcp-server/utils/invocation-idempotency.ts");
const { createIdempotencyRedisKey, normalizeIdempotencyKey } = loadModule("src/lib/mcp/idempotency/idempotencyStore.ts", {
  "@/lib/redis": { getRedis: async () => assert.fail("Redis must not be used by these pure tests") },
});

const script = 'const a = await hypertask.call("hypertask_tasks", {});\nreturn a;';
const changedScript = script.replace("return a", "return a.id");
const call = {
  runKey: "nightly-import",
  scriptHash: hashCodeModeScript(script),
  callIndex: 1,
  tool: "hypertask_tasks",
  action: "create",
  inputHash: "input-a",
};
const human = { userId: 6, agentId: null };
const isConflict = (error) =>
  error instanceof ScriptRunKeyConflictError &&
  error.code === "run_key_script_mismatch" &&
  error.status === 409 &&
  error.refusal.status === 409 &&
  error.refusal.reason === "run_key_script_mismatch";
const isInvalidRunKey = (error) =>
  error instanceof ScriptRunKeyError && error.status === 400 && error.refusal.field === "run_key";

test("a retry of the same script and call derives the same bounded key", () => {
  const first = deriveScriptCallIdempotencyKey(call);
  const retry = deriveScriptCallIdempotencyKey({ ...call, scriptHash: hashCodeModeScript(script) });

  assert.equal(first, retry);
  const longest = deriveScriptCallIdempotencyKey({ ...call, runKey: "k".repeat(128), tool: "t".repeat(5000) });
  for (const key of [first, longest]) {
    assert.ok(key.length <= 256);
    assert.equal(normalizeIdempotencyKey(key), key);
  }
});

test("changing any part of a call derives a different key", () => {
  const variants = [
    call,
    { ...call, runKey: "other-run" },
    { ...call, scriptHash: hashCodeModeScript(changedScript) },
    { ...call, callIndex: 2 },
    { ...call, tool: "hypertask_comments" },
    { ...call, action: "update" },
    { ...call, inputHash: "input-b" },
    { ...call, tool: "a", action: "bc" },
    { ...call, tool: "ab", action: "c" },
  ];
  assert.equal(new Set(variants.map(deriveScriptCallIdempotencyKey)).size, variants.length);
  for (const callIndex of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => deriveScriptCallIdempotencyKey({ ...call, callIndex }), RangeError);
  }
});

test("script hashes ignore line endings and outer whitespace only", () => {
  const hash = hashCodeModeScript(script);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashCodeModeScript(`\n${script.replaceAll("\n", "\r\n")}\r\n`), hash);
  assert.notEqual(hashCodeModeScript(changedScript), hash);
  assert.notEqual(hashCodeModeScript('return "a  b"'), hashCodeModeScript('return "a b"'));
});

test("a changed script under a used run key is refused and keeps the first binding", async () => {
  const ledger = new ScriptRunKeyLedger();
  await ledger.bind(human, call.runKey, call.scriptHash);
  await assert.rejects(ledger.bind(human, call.runKey, hashCodeModeScript(changedScript)), isConflict);
  await ledger.bind(human, call.runKey, call.scriptHash);
});

test("concurrent scripts under one run key have exactly one winner", async () => {
  const ledger = new ScriptRunKeyLedger();
  const results = await Promise.allSettled(["hash-a", "hash-b"].map((hash) => ledger.bind(human, call.runKey, hash)));
  assert.deepEqual(results.map(({ status }) => status), ["fulfilled", "rejected"]);
  assert.ok(isConflict(results[1].reason));
});

test("callers and agents sharing a run key never collide", async () => {
  const scopes = [human, { userId: 7, agentId: null }, { userId: 6, agentId: "agent-a" }, { userId: 6, agentId: "agent-b" }];
  const ledger = new ScriptRunKeyLedger();
  for (const [index, scope] of scopes.entries()) await ledger.bind(scope, call.runKey, `hash-${index}`);
  for (const [index, scope] of scopes.entries()) await ledger.bind(scope, call.runKey, `hash-${index}`);

  const derived = deriveScriptCallIdempotencyKey(call);
  const storedKeys = scopes.map(({ userId, agentId }) => createIdempotencyRedisKey("create_task", userId, derived, agentId));
  assert.equal(new Set(storedKeys).size, scopes.length);
});

test("a shared store decides the winner across ledgers and its failures surface", async () => {
  const store = new MemoryScriptRunKeyStore();
  await new ScriptRunKeyLedger(store).bind(human, call.runKey, "hash-a");
  await assert.rejects(new ScriptRunKeyLedger(store).bind(human, call.runKey, "hash-b"), isConflict);

  const offline = { bindIfAbsent: async () => { throw new Error("store offline"); } };
  await assert.rejects(new ScriptRunKeyLedger(offline).bind(human, call.runKey, "hash-a"), /store offline/);
});

test("the memory store stays bounded and forgets expired bindings", async () => {
  let now = 0;
  const store = new MemoryScriptRunKeyStore(2, () => now);
  for (const key of ["a", "b", "c"]) await store.bindIfAbsent(key, "first", 10);
  assert.equal(store.size, 2);
  assert.equal(await store.bindIfAbsent("c", "second", 10), "first");
  now = 10_000;
  assert.equal(await store.bindIfAbsent("c", "second", 10), "second");
});

test("run keys are trimmed and unsafe values are refused", () => {
  assert.equal(normalizeScriptRunKey("  retry 1  "), "retry 1");
  assert.equal(normalizeScriptRunKey("k".repeat(128)), "k".repeat(128));
  for (const invalid of ["", "   ", "\t\n", "k".repeat(129), "a\nb", "a\u0000b", "schl\u00fcssel", 42, {}]) {
    assert.throws(() => normalizeScriptRunKey(invalid), isInvalidRunKey);
  }
});

test("a bare JSON-RPC id never becomes an idempotency key", () => {
  for (const missing of [undefined, null]) assert.equal(normalizeScriptRunKey(missing), null);
  for (const requestId of ["1", "1:code:0"]) {
    for (const sessionId of [undefined, "", "  "]) {
      const invocation = { requestId, clientFingerprint: "shared-token", sessionId };
      assert.equal(idempotencyKeyForInvocation("create_task", invocation, { title: "A" }) ?? null, null);
      assert.deepEqual(idempotencyHeadersForInvocation("create_task", invocation, { title: "A" }), {});
    }
  }
});
