const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const yaml = require("js-yaml");

const SCRIPT = ".github/scripts/api-reachability.sh";
const URLS = [
  "https://mcp.hypertask.ai/mcp",
  "https://mcp.hypertask.ai/.well-known/oauth-protected-resource",
  "https://app.hypertask.ai/.well-known/oauth-authorization-server",
  "https://api.hypertask.ai/api/mcp/tasks",
  "https://app.hypertask.ai/api/mcp/tasks",
  "https://app.hypertask.ai/api/ai-chat/all-sessions",
  "https://app.hypertask.ai/api/ai/chat/stream",
];
const HEALTHY = [
  { status: "401", headers: 'WWW-Authenticate: Bearer resource_metadata="https://mcp.hypertask.ai/.well-known/oauth-protected-resource"\r\n', body: "{}" },
  { status: "200", body: JSON.stringify({ resource: URLS[0] }) },
  { status: "200", body: '{"token_endpoint":"https://app.hypertask.ai/api/oauth/token"}' },
  ...Array.from({ length: 4 }, () => ({ status: "401", body: '{"error":"Unauthorized"}' })),
];

const PROJECT_ID = "prj_oEok2iMNFPzj6AWe1KQBaIAcPaAf";
const TEAM_ID = "team_yureFlJZ6ibwebaOOkKc5whs";
const BYPASS_URL = `https://api.vercel.com/v1/security/firewall/bypass?projectId=${PROJECT_ID}&teamId=${TEAM_ID}`;
const BYPASS_RULES = ["0.0.0.0/0", "::/0"].map((Ip) => ({ Domain: "mcp.hypertask.ai", Action: "bypass", Ip }));
const firewallResponse = (result) => ({ status: "200", body: JSON.stringify({ result }) });

const RECORD_CALL = String.raw`record_call() {
  read -r sequence < "$STUB_DIR/sequence"
  printf '%s\0' "$@" > "$STUB_DIR/calls/$sequence"
  printf '%s\n' "$((sequence + 1))" > "$STUB_DIR/sequence"
}`;
const CURL_STUB = String.raw`#!/bin/sh
${RECORD_CALL}
record_call "$@"
url= headers= body= previous=
for arg in "$@"; do
  case "$previous" in
    -D) headers=$arg ;;
    -o) body=$arg ;;
  esac
  case "$arg" in
    https://*) [ -n "$url" ] || url=$arg ;;
  esac
  previous=$arg
done
case "$url" in
  https://api.telegram.org/*)
    printf '%s\n' "$url" >&2
    exit 7
    ;;
esac
responses=
while read -r index mapped; do
  if [ "$mapped" = "$url" ]; then responses=$STUB_DIR/responses/$index; fi
done < "$STUB_DIR/url-map"
if [ -z "$responses" ]; then
  printf 'unmapped URL: %s\n' "$url" >&2
  exit 1
fi
read -r attempt < "$responses/attempt"
read -r max < "$responses/max"
printf '%s\n' "$((attempt + 1))" > "$responses/attempt"
if [ "$attempt" -gt "$max" ]; then attempt=$max; fi
read -r status < "$responses/$attempt.status"
read -r code < "$responses/$attempt.exit"
if [ "$code" -eq 0 ]; then
  cat "$responses/$attempt.headers" > "$headers"
  cat "$responses/$attempt.body" > "$body"
else
  printf '%s\n' "$*" >&2
fi
printf '%s' "$status"
exit "$code"
`;
const NODE_STUB = String.raw`#!/bin/sh
${RECORD_CALL}
if [ "$1" = ".github/scripts/production-alert.mjs" ]; then
  record_call report "$2" "$3" "text=$4"
  exit 0
fi
exec "$REAL_NODE" "$@"
`;
const SLEEP_STUB = String.raw`#!/bin/sh
printf '%s\n' "$*" >> "$STUB_DIR/sleeps"
`;

async function writeResponses(directory, responses) {
  const entries = Object.entries(responses);
  await writeFile(join(directory, "url-map"), entries.map(([url], index) => `${index} ${url}\n`).join(""));
  await Promise.all(entries.map(async ([, sequence], index) => {
    const target = join(directory, "responses", String(index));
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "attempt"), "0\n");
    await writeFile(join(target, "max"), `${sequence.length - 1}\n`);
    await Promise.all(sequence.flatMap((response, attempt) => [
      writeFile(join(target, `${attempt}.status`), `${response.status || "000"}\n`),
      writeFile(join(target, `${attempt}.headers`), response.headers || ""),
      writeFile(join(target, `${attempt}.body`), response.body || ""),
      writeFile(join(target, `${attempt}.exit`), `${response.exit || 0}\n`),
    ]));
  }));
}

async function readCalls(directory) {
  const names = await readdir(join(directory, "calls"));
  names.sort((left, right) => Number(left) - Number(right));
  return Promise.all(names.map(async (name) =>
    (await readFile(join(directory, "calls", name), "utf8")).split("\0").slice(0, -1)));
}

function runScript(env) {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [SCRIPT], { env, timeout: 10000, stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"]) {
      child[stream].setEncoding("utf8");
      child[stream].on("data", (chunk) => { output[stream] += chunk; });
    }
    child.on("error", reject);
    child.on("close", (status, signal) => resolve({ ...output, status, signal }));
  });
}

async function forEachConcurrently(cases, check) {
  const queue = cases.values();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const item of queue) await check(item);
  }));
}

async function runProbe(overrides = {}, telegram = true, firewall = null) {
  const directory = await mkdtemp(join(tmpdir(), "api-reachability-"));
  try {
    const bin = join(directory, "bin");
    await mkdir(bin);
    await mkdir(join(directory, "calls"));
    await writeFile(join(directory, "sequence"), "0\n");
    for (const [name, stub] of Object.entries({ curl: CURL_STUB, node: NODE_STUB, sleep: SLEEP_STUB })) {
      await writeFile(join(bin, name), stub);
      await chmod(join(bin, name), 0o755);
    }
    const responses = Object.fromEntries(URLS.map((url, index) => [url, overrides[index] || [HEALTHY[index]]]));
    if (firewall) responses[BYPASS_URL] = firewall;
    await writeResponses(directory, responses);
    const output = await runScript({
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      REAL_NODE: process.execPath,
      STUB_DIR: directory,
      VERCEL_TOKEN: firewall ? "stub-vercel-token" : "",
      PROJECT_ID: PROJECT_ID,
      TEAM_ID: TEAM_ID,
      TG_TOKEN: telegram ? "stub-secret-token" : "",
      TG_CHAT: telegram ? "stub-secret-chat" : "",
    });
    assert.equal(output.signal, null, "probe script was killed before finishing");
    const calls = await readCalls(directory);
    const sleeps = await readFile(join(directory, "sleeps"), "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    assert.doesNotMatch(output.stdout + output.stderr, /stub-secret-token|stub-secret-chat|stub-vercel-token/);
    return { ...output, calls, sleeps: sleeps.trim() ? sleeps.trim().split("\n") : [] };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("API reachability job runs on every watch tick, bounded runner and existing Vercel and Telegram secrets", async () => {
  const workflow = yaml.load(await readFile(".github/workflows/prod-health.yml", "utf8"));
  const watch = yaml.load(await readFile(".github/workflows/production-watch.yml", "utf8"));
  const job = workflow.jobs["api-reachability"];
  const pusher = workflow.jobs["pusher-status"];
  assert.ok(job);
  assert.equal(job.if, "${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' }}");
  const watchScript = await readFile(".github/scripts/production-watch.cjs", "utf8");
  assert.match(watchScript, /TICK_GAP_MS = 5 \* 60 \* 1000/);
  assert.match(watchScript, /name: 'api-reachability', file: '\.github\/scripts\/api-reachability\.sh'/);
  assert.deepEqual(watch.on.schedule, [{ cron: "7-59/30 * * * *" }]);
  assert.equal(job["runs-on"], pusher["runs-on"]);
  assert.equal(job["timeout-minutes"], 10);
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.equal(workflow.env.PROJECT_ID, PROJECT_ID);
  assert.equal(workflow.env.TEAM_ID, TEAM_ID);
  assert.equal(job.steps[0].uses, workflow.jobs.health.steps[0].uses);
  const step = job.steps.find((item) => item.run);
  assert.equal(step.run, `bash ${SCRIPT}`);
  assert.deepEqual(step.env, {
    ALERT_GITHUB_TOKEN: '${{ secrets.AUTOMERGE_TOKEN }}',
    HYPERTASK_MCP_TOKEN: '${{ secrets.HYPERTASK_MCP_TOKEN }}',
    TG_TOKEN: '${{ secrets.TELEGRAM_BOT_TOKEN }}',
    TG_CHAT: '${{ secrets.TELEGRAM_CHAT_ID }}',
    VERCEL_TOKEN: '${{ secrets.VERCEL_TOKEN }}',
  });
  const script = await readFile(SCRIPT, "utf8");
  assert.match(script, /set -euo pipefail/);
  assert.match(script, /x-vercel-mitigated/);
  assert.match(script, /401 initialize/);
  assert.match(script, /www-authenticate:.*resource_metadata=/);
  for (const url of URLS) assert.ok(script.includes(url));
});

test("healthy probes use unauthenticated MCP, CLI/API and AI chat requests with pinned statuses and bounded requests", async () => {
  const output = await runProbe({}, false);
  assert.equal(output.status, 0, output.stdout + output.stderr);
  assert.match(output.stdout, /API reachability checks passed/);
  assert.equal(output.calls.length, URLS.length);
  assert.deepEqual(output.sleeps, []);
  for (const [index, call] of output.calls.entries()) {
    assert.ok(call.includes(URLS[index]));
    assert.equal(call[call.indexOf("--max-time") + 1], "20");
    assert.ok(!call.some((arg) => /^authorization:/i.test(arg)));
  }
  const initialize = output.calls[0];
  assert.equal(initialize[initialize.indexOf("-X") + 1], "POST");
  assert.ok(initialize.includes("content-type: application/json"));
  assert.ok(initialize.includes("accept: application/json, text/event-stream"));
  const body = JSON.parse(initialize[initialize.indexOf("-d") + 1]);
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.method, "initialize");
  assert.ok(body.params.protocolVersion);
  assert.ok(body.params.capabilities);
  assert.ok(body.params.clientInfo.name);
  for (const call of output.calls.slice(1, -1)) assert.ok(!call.includes("-X") && !call.includes("-d"));
  const stream = output.calls.at(-1);
  assert.equal(stream[stream.indexOf("-X") + 1], "POST");
  assert.ok(stream.includes("content-type: application/json"));
  assert.equal(stream[stream.indexOf("-d") + 1], "{}");
  assert.match(output.stdout, /No VERCEL_TOKEN; skipped firewall bypass setting guard/);
});

test("persistent challenges and invalid expectations retry and send exactly one actionable alert", async () => {
  const cases = [
    ...URLS.map((_, index) => [index, { ...HEALTHY[index], headers: "X-Vercel-Mitigated: challenge\r\n", status: "403" }]),
    ...URLS.map((_, index) => [index, { ...HEALTHY[index], headers: (HEALTHY[index].headers || "") + "x-vercel-mitigated: other\r\n" }]),
    ...URLS.map((_, index) => [index, { ...HEALTHY[index], status: "500" }]),
    ...URLS.map((_, index) => [index, { status: "000", exit: 28 }]),
    ...URLS.slice(3).flatMap((_, index) => ["200", "400", "403"].map((status) => [index + 3, { ...HEALTHY[index + 3], status }])),
    [0, { ...HEALTHY[0], status: "200" }],
    [0, { ...HEALTHY[0], headers: "WWW-Authenticate: Bearer\r\n" }],
    [0, { ...HEALTHY[0], headers: "Other: resource_metadata=wrong-header\r\n" }],
    [1, { status: "200", body: '{"resource":"https://wrong.example/mcp"}' }],
    [1, { ...HEALTHY[1], status: "500" }],
    [1, { status: "200", body: "not JSON" }],
    [2, { status: "200", body: "{}" }],
    [2, { status: "200", body: '{"token_endpoint":""}' }],
    [2, { ...HEALTHY[2], status: "500" }],
    [2, { status: "200", body: "not JSON" }],
    [0, { status: "000", exit: 28 }],
  ];
  await forEachConcurrently(cases, async ([index, response]) => {
    const output = await runProbe({ [index]: [response] });
    assert.equal(output.status, 1, output.stdout + output.stderr);
    assert.equal(output.calls.filter((call) => call.includes(URLS[index])).length, 3);
    assert.deepEqual(output.sleeps, ["2", "2"]);
    const alerts = output.calls.filter((call) => call[0] === "report");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0][1], response.headers?.toLowerCase().includes("x-vercel-mitigated:") ? "setup" : "live");
    const text = alerts[0].find((arg) => arg.startsWith("text="));
    assert.ok(text.includes(URLS[index]));
    assert.ok(text.includes(`status=${response.status}`));
    assert.match(text, /x-vercel-mitigated=/);
    assert.match(text, /Likely fix: the Vercel firewall system bypass for the affected host on project hypertasks-prod/);
    if (response.headers?.includes("challenge")) assert.match(text, /x-vercel-mitigated=challenge/);
  });
});

test("transient failures recover without an alert and stale challenge headers do not leak", async () => {
  const output = await runProbe(Object.fromEntries(URLS.map((_, index) => [index, [
    { status: "403", headers: "x-vercel-mitigated: challenge\r\n" },
    { status: "000", exit: 28 },
    HEALTHY[index],
  ]])));
  assert.equal(output.status, 0, output.stdout + output.stderr);
  assert.equal(output.calls.length, URLS.length * 3);
  assert.equal(output.sleeps.length, URLS.length * 2);
  assert.match(output.stdout, /status=000, x-vercel-mitigated=none/);
});

test("multiple failed URLs share one alert and local failure needs no Telegram secrets", async () => {
  const overrides = Object.fromEntries(URLS.map((_, index) => [index, [{ status: "403", headers: "x-vercel-mitigated:\r\n" }]]));
  for (const telegram of [true, false]) {
    const output = await runProbe(overrides, telegram);
    assert.equal(output.status, 1, output.stdout + output.stderr);
    const alerts = output.calls.filter((call) => call[0] === "report");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0][1], "setup");
    assert.match(output.stdout, /x-vercel-mitigated=\(empty\)/);
    if (telegram) {
      const text = alerts[0].find((arg) => arg.startsWith("text="));
      for (const url of URLS) assert.ok(text.includes(`${url}: status=403, x-vercel-mitigated=(empty)`));
      assert.match(text, /Ensure all-sources bypass entries for mcp\.hypertask\.ai\./);
      assert.doesNotMatch(text, /BOTH|bypass entries for app\.hypertask\.ai/);
    }
  }
});

test("firewall guard accepts MCP IPv4 and IPv6 all-sources entries without requiring an app bypass and authenticates only the Vercel request", async () => {
  for (const rules of [
    BYPASS_RULES,
    [...BYPASS_RULES, { Domain: "app.hypertask.ai", Action: "bypass", Ip: "80.190.82.74" }],
  ]) {
    const output = await runProbe({}, false, [firewallResponse(rules)]);
    assert.equal(output.status, 0, output.stdout + output.stderr);
    assert.equal(output.calls.length, URLS.length + 1);
    assert.deepEqual(output.sleeps, []);
    for (const call of output.calls.slice(0, -1)) {
      assert.ok(!call.some((arg) => /^authorization:/i.test(arg) || arg.includes("stub-vercel-token")));
    }
    const call = output.calls.at(-1);
    assert.ok(call.includes(BYPASS_URL));
    assert.ok(call.includes("Authorization: Bearer stub-vercel-token"));
    assert.equal(call[call.indexOf("--max-time") + 1], "20");
    assert.ok(!call.includes("-X") && !call.includes("-d"));
  }
});

test("firewall guard rejects missing, IP-scoped, malformed, challenged and failed settings with one safe alert", async () => {
  const cases = [
    firewallResponse([]),
    ...BYPASS_RULES.map((_, index) => firewallResponse(BYPASS_RULES.filter((_, other) => index !== other))),
    firewallResponse([{ Domain: "mcp.hypertask.ai", Action: "bypass", Ip: "80.190.82.74" }]),
    firewallResponse([{ Domain: "app.hypertask.ai", Action: "bypass", Ip: "80.190.82.74" }]),
    ...BYPASS_RULES.map((_, index) => firewallResponse(BYPASS_RULES.map((rule, other) => index === other ? { ...rule, Ip: "192.0.2.1" } : rule))),
    ...BYPASS_RULES.map((_, index) => firewallResponse(BYPASS_RULES.map((rule, other) => index === other ? { ...rule, Action: "block" } : rule))),
    firewallResponse(BYPASS_RULES.map((rule) => ({ ...rule, Action: "block" }))),
    ...["app.hypertask.ai", "wrong.example"].map((Domain) => firewallResponse(BYPASS_RULES.map((rule) => ({ ...rule, Domain })))),
    ...BYPASS_RULES.map((_, index) => firewallResponse(BYPASS_RULES.map((rule, other) => index === other ? { ...rule, Domain: "app.hypertask.ai" } : rule))),
    firewallResponse(BYPASS_RULES.map(({ Domain, Action }) => ({ Domain, Action }))),
    { status: "200", body: "not JSON" },
    { status: "200", body: "{}" },
    { status: "200", body: '{"result":null}' },
    { status: "200", body: '{"result":{"error":"stub-vercel-token"}}' },
    { ...firewallResponse(BYPASS_RULES), headers: "X-Vercel-Mitigated: challenge\r\n" },
    { ...firewallResponse(BYPASS_RULES), headers: "x-vercel-mitigated:\r\n" },
    { ...firewallResponse(BYPASS_RULES), status: "401" },
    { ...firewallResponse(BYPASS_RULES), status: "500" },
    { status: "000", exit: 28 },
  ];
  await forEachConcurrently(cases, async (response) => {
    const output = await runProbe({}, true, [response]);
    assert.equal(output.status, 1, output.stdout + output.stderr);
    assert.equal(output.calls.filter((call) => call.includes(BYPASS_URL)).length, 3);
    assert.deepEqual(output.sleeps, ["2", "2"]);
    const alerts = output.calls.filter((call) => call[0] === "report");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0][1], "setup", "settings alone are not a proven outage");
    const text = alerts[0].find((arg) => arg.startsWith("text="));
    assert.ok(text.includes(`${BYPASS_URL}: status=${response.status}, x-vercel-mitigated=`));
    assert.match(text, /Vercel firewall system bypass.*project hypertasks-prod/);
    assert.match(text, /Ensure all-sources bypass entries for mcp\.hypertask\.ai\./);
    assert.doesNotMatch(text, /BOTH|bypass entries for app\.hypertask\.ai/);
    assert.doesNotMatch(text, /stub-vercel-token/);
  });
});

test("firewall retries clear stale headers and combined probe and guard failures are all listed", async () => {
  const recovered = await runProbe({}, true, [
    { ...firewallResponse(BYPASS_RULES), headers: "x-vercel-mitigated: challenge\r\n" },
    { status: "000", exit: 28 },
    firewallResponse(BYPASS_RULES),
  ]);
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.equal(recovered.calls.length, URLS.length + 3);
  assert.deepEqual(recovered.sleeps, ["2", "2"]);
  assert.match(recovered.stdout, /status=000, x-vercel-mitigated=none/);

  const overrides = Object.fromEntries(URLS.map((_, index) => [index, [{ status: "503", headers: "x-vercel-mitigated: challenge\r\n" }]]));
  const output = await runProbe(overrides, true, [firewallResponse([])]);
  assert.equal(output.status, 1, output.stdout + output.stderr);
  const alerts = output.calls.filter((call) => call[0] === "report");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0][1], "setup");
  const text = alerts[0].find((arg) => arg.startsWith("text="));
  for (const url of URLS) assert.ok(text.includes(`${url}: status=503, x-vercel-mitigated=challenge`));
  assert.ok(text.includes(`${BYPASS_URL}: status=200, x-vercel-mitigated=none`));
});
