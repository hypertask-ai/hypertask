const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const checks = ["webhook-retry", "webhook-retry-9466"];
const stub = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("-version")) process.exit(0);
const { checks } = JSON.parse(fs.readFileSync(process.env.STUB_RECORD, "utf8"));
const config = process.argv[process.argv.indexOf("-config") + 1];
const property = fs.readFileSync(config, "utf8").trim().split(/\\s+/).at(-1);
const id = Object.keys(checks).find((name) => path.basename(config).startsWith("formal-" + name + "-" + property + "-"));
const expected = checks[id].properties.find(({ name }) => name === property);
const log = (event) => fs.appendFileSync(process.env.STUB_LOG, event + "\\n");
log("start");
setTimeout(() => {
  log("end");
  if (expected.expect === "holds" || property === process.env.STUB_HOLDS) process.exit(0);
  console.log("Error: Invariant " + property + " is violated");
  for (const action of expected.witness) console.log("<" + action + " line 1>");
  process.exitCode = 12;
}, property === "AttemptsBound" ? 600 : 200);
`;

function runWithStub(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "formal-runner-"));
  try {
    const java = path.join(dir, "java");
    const log = path.join(dir, "log");
    fs.writeFileSync(java, stub, { mode: 0o755 });
    const result = spawnSync(process.execPath, ["scripts/formal-verification/run.mjs", ...checks], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, JAVA: java, TLA2TOOLS: "stub.jar", STUB_LOG: log, STUB_RECORD: path.join(root, "verification/formal/checks.json"), ...extra },
    });
    let active = 0;
    let peak = 0;
    const events = fs.readFileSync(log, "utf8").trim().split("\n");
    for (const event of events) {
      active += event === "start" ? 1 : -1;
      peak = Math.max(peak, active);
    }
    return { ...result, peak, runs: events.length / 2 };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("models run together within the limit and report in record order", () => {
  const result = runWithStub();
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.runs, 6);
  assert.ok(result.peak <= 4, `peak ${result.peak}`);
  if (os.availableParallelism() > 1) assert.ok(result.peak > 1, `peak ${result.peak}`);
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /ok webhook-retry matches .*AttemptsBound holds, PostsWithinCap holds, SuccessNotReportedFailed holds$/);
  assert.match(lines[1], /ok webhook-retry-9466 matches .*AttemptsBound holds, PostsWithinCap violated .*, SuccessNotReportedFailed violated/);
});

test("a model that stops matching its record still fails the run", () => {
  const result = runWithStub({ STUB_HOLDS: "PostsWithinCap" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /ok webhook-retry matches/);
  assert.match(result.stdout, /FAIL webhook-retry-9466 PostsWithinCap expected violated, got holds/);
});
