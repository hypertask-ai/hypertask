const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const script = path.join(root, ".github/scripts/client-ai-health-monitor.mjs");
const monitor = import(script);
const row = ({ event = "ai_chat_turn", team = "team_a", user = "", provider = "byok:claude", model = "claude-sonnet-5-6", failed = 0, ok = 0, classes = [], statuses = [], reasons = [], rejected = 0 }) =>
  [event, team, user, provider, model, failed, ok, classes, statuses, reasons, rejected];

function fakeServices({ results = [], tasks = [], posthog = {} }) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: options.body && JSON.parse(options.body) });
    if (new URL(url).hostname === "eu.posthog.com") return Response.json({ results, ...posthog.page }, { status: posthog.status ?? 200 });
    return Response.json(options.method === "POST" ? { task: { id: 1 } } : { tasks });
  };
  const run = async () => (await monitor).runMonitor({ fetchImpl, apiKey: "test", token: "test", runId: "42", wait: async () => {} });
  return { run, calls, created: () => calls.filter((call) => call.url.endsWith("/tasks/create")) };
}

test("a clean window files nothing", async () => {
  const services = fakeServices({ results: [] });
  assert.deepEqual(await services.run(), []);
  assert.equal(services.calls.length, 1);
});

test("one failed request stays quiet even when it is retried", async () => {
  const { findOutages } = await monitor;
  assert.deepEqual(findOutages([row({ failed: 1 }), row({ event: "$ai_generation", failed: 3 })]), []);
});

test("retried generation requests that recover do not trigger a false outage", async () => {
  const { findOutages } = await monitor;
  assert.deepEqual(findOutages([row({ event: "$ai_generation", failed: 4, ok: 2 })]), []);
  assert.deepEqual(findOutages([row({ event: "$ai_generation", failed: 20, ok: 10 })]), []);
  assert.equal(findOutages([row({ event: "$ai_generation", failed: 6, ok: 0 })]).length, 1);
  assert.equal(findOutages([row({ event: "$ai_generation", failed: 9, ok: 1 })]).length, 1);
});

test("failure rate decides when some turns succeed", async () => {
  const { findOutages } = await monitor;
  assert.equal(findOutages([row({ failed: 2, ok: 1 })]).length, 0);
  assert.equal(findOutages([row({ failed: 3, ok: 4 })]).length, 0);
  assert.equal(findOutages([row({ failed: 3, ok: 3 })]).length, 1);
});

test("a client outage files one urgent ticket without private text", async () => {
  const services = fakeServices({ results: [row({ failed: 2, classes: ["auth_or_refusal", "", "Key for person@example.com"] })] });
  const [outage] = await services.run();
  assert.equal(outage.action, "created");
  const [{ body, options }] = services.created();
  assert.equal(body.project_id, 15);
  assert.equal(body.priority, "urgent");
  assert.equal(body.title, "[BUGFIX] Client AI is failing: byok:claude claude-sonnet-5-6 (team team_a)");
  assert.match(body.description, /2 failed and 0 succeeded in the last 30 minutes/);
  assert.match(body.description, /own key/);
  assert.match(body.description, /Error class: auth_or_refusal</);
  assert.doesNotMatch(JSON.stringify(body), /@|person/);
  assert.match(options.headers["Idempotency-Key"], /-42-/);
});

test("an open ticket suppresses a repeat, a finished or different one does not", async () => {
  const { findOutages } = await monitor;
  const results = [row({ failed: 2 })];
  const [{ title }] = findOutages(results);
  const open = fakeServices({ results, tasks: [{ title, sectionIsDone: false }] });
  assert.equal((await open.run())[0].action, "already open");
  assert.equal(open.created().length, 0);
  for (const task of [{ title, sectionIsDone: true }, { title: title.replace("team_a", "team_b") }]) {
    const services = fakeServices({ results, tasks: [task] });
    await services.run();
    assert.equal(services.created().length, 1);
  }
});

test("each provider and each client is judged separately", async () => {
  const { findOutages, describeOutage } = await monitor;
  const routes = { "byok:claude": /own key/, "platform:anthropic": /direct provider credit/, "platform:google": /direct provider credit/, gateway: /AI gateway/ };
  const outages = findOutages([
    ...Object.keys(routes).map((provider) => row({ provider, failed: 2 })),
    row({ team: "team_b", ok: 50 }),
    row({ team: "", user: "7", failed: 2 }),
  ]);
  assert.equal(outages.length, 5);
  assert.equal(new Set(outages.map(({ title }) => title)).size, 5);
  assert.equal(outages[4].client, "user 7");
  for (const outage of outages.slice(0, 4)) assert.match(describeOutage(outage), routes[outage.provider]);
});

test("the query reads production outcomes only and never message content", async () => {
  const services = fakeServices({});
  await services.run();
  const { query } = services.calls[0].body.query;
  assert.match(query, /ht_environment = 'production'/);
  assert.match(query, /INTERVAL 30 MINUTE/);
  assert.doesNotMatch(query, /ai_input|ai_output|\$ai_error|email|person/);
});

test("an unreadable PostHog answer fails instead of looking clean", async () => {
  for (const posthog of [{ status: 503 }, { page: { hasMore: true } }, { page: { results: null } }, { page: { results: [["bad"]] } }]) {
    await assert.rejects(fakeServices({ posthog }).run(), /PostHog AI health/);
  }
});

test("fixture mode reports outages without credentials or network", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "client-ai-health-"));
  const fixture = path.join(directory, "rows.json");
  const offline = path.join(directory, "offline.mjs");
  writeFileSync(fixture, JSON.stringify({ results: [row({ failed: 2 })] }));
  writeFileSync(offline, "globalThis.fetch = () => { throw new Error('network used'); };");
  const output = execFileSync(process.execPath, ["--import", offline, script, "--fixture", fixture], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.match(output, /1 failing setup/);
  assert.match(output, /byok:claude: 2 failed, 0 succeeded, ticket dry run/);
  assert.doesNotMatch(output, /team_a/);
});

test("failed turns carry the client team and a safe error class", () => {
  const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } });
  const { buildAiChatTurnCapture } = jiti(path.join(root, "src/lib/telemetry/aiChatObservability.ts"));
  const { properties } = buildAiChatTurnCapture({
    event: "ai_chat_turn", userId: 7, teamId: "team_a", model: "m", provider: "byok:claude", traceId: "t",
    outcome: "failed", latencyMs: 1, providerError: { errorClass: "auth_or_refusal", statusCode: 401, providerErrorType: "authentication_error" },
  }, "production");
  assert.equal(properties.ht_team_id, "team_a");
  assert.equal(properties.ht_error_class, "auth_or_refusal");
});
