const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { execFileSync, spawnSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL, fileURLToPath } = require("node:url");
const vm = require("node:vm");
const ts = require("typescript");
const yaml = require("js-yaml");

const source = file => readFileSync(path.join(__dirname, "..", file), "utf8");
const runner = import("../scripts/visual-regression-ci.mjs");

function loadConfig() {
  const code = ts.transpileModule(source("e2e/visual/playwright.visual.config.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require: name => name === "@playwright/test" ? { defineConfig: config => config } : require(name),
    process: { env: { VISUAL_SNAPSHOT_DIR: "/expected", BROWSER_SMOKE_STATE_FILE: "/private/state.json" } },
  });
  return exports.default;
}

async function seed(visual) {
  const writes = new Map();
  const calls = [];
  let nextId = 0;
  let user;
  const prisma = new Proxy({ $disconnect: async () => {} }, {
    get(target, model) {
      if (model in target) return target[model];
      return {
        async create({ data }) {
          calls.push({ model, data });
          const row = { id: ++nextId, ...data };
          if (model === "user") {
            row.UserSetting = { id: ++nextId, ...data.UserSetting.create };
            user = row;
          }
          return row;
        },
        async createMany({ data }) { calls.push({ model, data }); },
        async update({ data }) { if (model === "user") Object.assign(user, data); },
        async findUnique() { return user; },
        async upsert() {},
      };
    },
  });
  const modules = file => {
    if (file.endsWith("prisma.ts")) return prisma;
    if (file.endsWith("modeCache.ts")) return { withFlagModeInvalidation: fn => fn() };
    if (file.endsWith("session.ts")) return { SESSION_TTL_SECONDS: 3600, signSession: () => "fake-session" };
    if (file.endsWith("flags.ts")) return { FEATURE_FLAG_KEYS: [], defaultFeatureFlagMode: () => "OFF" };
    if (file.endsWith("redis.ts")) return { getRedis: async () => ({ disconnect() {} }) };
    if (file.endsWith("verifyJwt.ts")) return { createMcpToken: () => "fake-agent-token", agentTokenCredentialFields: () => ({}) };
    throw new Error(`Unexpected mock module ${file}`);
  };
  const file = pathToFileURL(path.join(__dirname, "../scripts/seed-browser-smoke.mjs")).href;
  const code = source("scripts/seed-browser-smoke.mjs").replace(/^import .*;\n/gm, "").replaceAll("import.meta.url", JSON.stringify(file));
  const context = {
    appendFile: async () => {}, mkdir: async () => {},
    readFile: async name => readFileSync(name, "utf8"),
    writeFile: async (name, body, options) => writes.set(path.basename(name), { body: JSON.parse(body), options }),
    createRequire: () => () => () => modules,
    path, randomUUID: () => "random-run", fileURLToPath,
    QA_ACCOUNT_STATE: null, localFlagModes: null, readPlainQaFlags: null,
    process: { env: { BROWSER_SMOKE_STATE_FILE: "/private/smoke-state.json", GITHUB_OUTPUT: "/private/output", DATABASE_URL: "postgresql://localhost/fixture", REDIS_URL: "redis://localhost" }, argv: visual ? ["node", "seed", "--visual"] : ["node", "seed"], pid: 42 },
    console: { log() {} }, URL,
  };
  const execute = new Function(...Object.keys(context), `return (async () => { ${code} })()`);
  await execute(...Object.values(context));
  return { writes, calls };
}

test("workflow is informational, read-only, path-scoped and uses the smoke services/environment", () => {
  const workflow = source(".github/workflows/visual-regression.yml");
  assert.match(workflow, /name: Visual Regression/);
  assert.equal(yaml.load(workflow).on.pull_request, undefined);
  assert.deepEqual(yaml.load(workflow).on.push.branches, ["production"]);
  assert.match(workflow, /workflow_dispatch:[\s\S]*base:[\s\S]*default: production[\s\S]*head:/);
  const scope = source(".github/scripts/visual-change-scope.cjs");
  for (const pattern of ["src/app/**", "src/components/**", "src/hooks/**", "src/styles/**", "styles/**", "**/*.css", "tailwind.config.*", "public/**", "e2e/visual/**", "scripts/seed-browser-smoke.mjs", "scripts/visual-regression-ci.mjs", ".github/workflows/visual-regression.yml"]) assert.ok(scope.includes(`'${pattern}'`), pattern);
  for (const pattern of ["src/app/api/**", "**/*.md"]) assert.ok(scope.includes(`'${pattern}'`), pattern);
  const parsed = yaml.load(workflow);
  const job = parsed.jobs["visual-regression"];
  assert.deepEqual(job.permissions, { contents: "read", packages: "read" });
  const visualRegressionOnly = yaml.dump({ jobs: { "visual-regression": job } });
  assert.doesNotMatch(visualRegressionOnly, /secrets\.|: write|workflow_run|pull_request_target/);
  assert.doesNotMatch(workflow, /workflow_run|pull_request_target/);
  assert.deepEqual(parsed.on.schedule.map(entry => entry.cron), ["5 4 * * 1", "53 3 * * *"]);
  const weeklyFiling = parsed.jobs["verify-qa"].steps.find(step => step.name === "File weekly result on board 15");
  assert.equal(weeklyFiling.env.HYPERTASK_MCP_TOKEN, "${{ secrets.HYPERTASK_MCP_TOKEN }}");
  const filesWeekly = (event, { journey = "", head = "" } = {}) => vm.runInNewContext(
    weeklyFiling.if.replace(/^\$\{\{\s*|\s*\}\}$/g, ""),
    { always: () => true, github: { event_name: event }, inputs: { journey, head } });
  assert.equal(filesWeekly("schedule"), true);
  assert.equal(filesWeekly("workflow_dispatch", { journey: "inbox-cycle", head: "production" }), true);
  assert.equal(filesWeekly("workflow_dispatch", { journey: "inbox-cycle", head: "runner7/hyci-205" }), false);
  assert.equal(filesWeekly("workflow_dispatch", { journey: "inbox-cycle-broken", head: "production" }), false);
  assert.equal(filesWeekly("push"), false);
  const evaluate = (expression, event, journey, cron) => vm.runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, ""), {
    github: { event_name: event, event: { pull_request: { number: event === "pull_request" ? 19 : null, draft: false }, schedule: cron }, ref: "refs/heads/production", sha: "push-sha" },
    inputs: { journey }, format: (template, value) => template.replace("{0}", value),
  });
  for (const [event, journey, group, cancel, visual, verify, cron] of [
    ["push", "", "visual-regression-refs/heads/production", false, true, false, undefined],
    ["schedule", "", "feature-map-live-weekly", false, true, true, "5 4 * * 1"],
    ["schedule", "", "feature-map-live-weekly", false, true, false, "53 3 * * *"],
    ["workflow_dispatch", "", "visual-regression-push-sha", true, true, false, undefined],
    ["workflow_dispatch", "visual", "visual-regression-push-sha", true, true, false, undefined],
    ["workflow_dispatch", "inbox-cycle", "verify-qa", false, false, true, undefined],
    ["workflow_dispatch", "inbox-cycle-broken", "verify-qa", false, false, true, undefined],
  ]) {
    assert.equal(evaluate(parsed.concurrency.group, event, journey, cron), group);
    assert.equal(evaluate(parsed.concurrency["cancel-in-progress"], event, journey, cron), cancel);
    assert.equal(evaluate(job.if, event, journey, cron), visual);
    assert.equal(evaluate(parsed.jobs["verify-qa"].if, event, journey, cron), verify);
  }
  assert.equal(evaluate(parsed.jobs["verify-qa"].if, "schedule", "", "53 3 * * *"), false, "the daily visual cron must not start the weekly inbox journey");
  assert.match(parsed.concurrency["cancel-in-progress"], /github\.event_name != 'push' \}\}$/);
  const groupFor = (event, journey, head) => vm.runInNewContext(
    parsed.concurrency.group.replace(/^\$\{\{\s*|\s*\}\}$/g, ""),
    { github: { event_name: event, event: { pull_request: { number: null } }, ref: "refs/heads/production", sha: "push-sha" }, inputs: { journey, head }, format: (template, value) => template.replace("{0}", value) });
  assert.equal(groupFor("workflow_dispatch", "inbox-cycle", "production"), "feature-map-live-weekly");
  assert.equal(groupFor("workflow_dispatch", "inbox-cycle", "runner7/hyci-205"), "verify-qa");
  assert.match(workflow, /name: visual-regression/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /timeout-minutes: 35/);
  assert.match(workflow, /node-version: \^24\.\d+\.\d+/);
  assert.match(workflow, /@playwright\/test@\$version/);
  assert.match(workflow, /github\.event\.pull_request\.base\.sha \|\| inputs\.base/);
  assert.match(workflow, /github\.event\.pull_request\.head\.sha \|\| inputs\.head/);
  assert.equal(job.steps.filter(step => step.with?.["persist-credentials"] === false).length, 2);
  const smoke = source(".github/workflows/ci-tests.yml");
  for (const service of ["postgres", "redis"]) {
    const image = workflow.match(new RegExp(`image: (ghcr\\.io/hypertask-ai/ci-${service}:[^\\n]+)`))[1];
    assert.ok(smoke.includes(image));
    assert.deepEqual(job.services[service], yaml.load(smoke).jobs["browser-smoke-desktop"].services[service]);
    assert.deepEqual(job.services[service], yaml.load(smoke).jobs["browser-smoke-mobile"].services[service]);
  }
  const credentialSteps = text => text.split("      - name: Prepare disposable local credentials").slice(1)
    .map(block => { const end = block.search(/\n {6}- /); return end === -1 ? block : block.slice(0, end); })
    .map(block => block.split("\n").filter(line => !/^        if: /.test(line)).join("\n"));
  const sharedEnvironment = steps => steps.filter(step => step.includes('          } >> "$GITHUB_ENV"'));
  const buildEnvironment = steps => steps.filter(step => step.includes('          } > "$RUNNER_TEMP/production-build.env"'));
  const visualSteps = credentialSteps(workflow);
  const smokeSteps = credentialSteps(smoke);
  const smokeEnvironments = [...sharedEnvironment(visualSteps), ...sharedEnvironment(smokeSteps)];
  assert.equal(buildEnvironment(smokeSteps).length, 1, "the production build hands its environment to docker as a file");
  assert.equal(smokeEnvironments.length, visualSteps.length + smokeSteps.length - 1, "every credentials step but the production build exports the shared environment");
  assert.equal(new Set(smokeEnvironments).size, 1, "every smoke consumer must share one environment");
  const compareJob = yaml.load(smoke).jobs["visual-compare"];
  assert.deepEqual(compareJob.permissions, { contents: "read", packages: "read", actions: "read" });
  for (const service of ["postgres", "redis"]) assert.deepEqual(compareJob.services[service], job.services[service]);
  assert.deepEqual(compareJob.steps.find(step => step.name === "Upload visual differences").with.path.trim().split("\n"), ["test-results/**/*.png", "test-results/**/error-context.md", "test-results/**/trace.zip"]);
  assert.match(workflow, /retention-days: 7/);
  assert.equal(job.steps.find(step => step.name === "Summarize failed screens").if, "always() && hashFiles('head/scripts/visual-regression-ci.mjs') != ''");
  assert.equal(compareJob.steps.find(step => step.name === "Summarize failed screens").if, "always() && steps.scope.outputs.visual_needed != 'false' && hashFiles('head/scripts/visual-regression-ci.mjs') != ''");
  assert.equal(compareJob.steps.find(step => step.name === "Upload visual differences").with["if-no-files-found"], "ignore");
  const required = yaml.load(source("docs/ci-policy.yml")).required_checks.contexts;
  assert.equal(required.includes("visual-regression"), false);
  assert.equal(required.includes("verify-qa"), false);
  assert.match(source("docs/ci.md"), /Visual change approved: <ticket URL>/);
  assert.doesNotMatch(source("docs/ci.md"), /visual\/harness\.mjs|visual\/baseline/);
});

test("baseline caches key on the base render source and every successful capture saves the screens", () => {
  const workflow = yaml.load(source(".github/workflows/visual-regression.yml"));
  assert.deepEqual(workflow.on.push.branches, ["production"]);
  const steps = workflow.jobs["visual-regression"].steps;
  const identify = steps.find(step => step.id === "baseline");
  assert.equal(identify.env, undefined);
  assert.match(identify.run, /awk -F'\\t' '\$2 !~ \/\^\(docs\|tests\|\\\.github\|\\\.claude\)\\\/\//);
  const restore = steps.find(step => step.id === "baseline-cache");
  assert.match(restore.uses, /^actions\/cache\/restore@[a-f0-9]{40}$/);
  assert.equal(restore.with.path, "${{ runner.temp }}/visual-expected");
  assert.equal(restore.with["restore-keys"], undefined);
  assert.ok(restore.with.key.startsWith("visual-base-v3-${{ runner.os }}-${{ runner.arch }}-${{ steps.fonts.outputs.fonts }}-${{ steps.baseline.outputs.render }}-"));
  assert.ok(!restore.with.key.includes("steps.baseline.outputs.sha"));
  assert.ok(!restore.with.key.includes("steps.baseline.outputs.image"));
  assert.ok(!identify.run.includes("ImageVersion"));
  for (const input of ["head/e2e/visual/**", "head/scripts/seed-browser-smoke.mjs", "head/scripts/premerge-local-search.mjs", "head/scripts/visual-regression-ci.mjs", "head/.github/workflows/visual-regression.yml"]) assert.ok(restore.with.key.includes(input), input);
  const save = steps.find(step => step.name === "Save successful visual baseline");
  assert.equal(save.if, "success() && steps.baseline-cache.outputs.cache-hit != 'true'");
  assert.match(save.uses, /^actions\/cache\/save@[a-f0-9]{40}$/);
  assert.equal(save.with.path, restore.with.path);
  assert.equal(save.with.key, "${{ steps.baseline-cache.outputs.cache-primary-key }}");
  assert.ok(steps.indexOf(save) > steps.findIndex(step => step.name === "Build and capture base, then compare head"));
  const publish = steps.find(step => step.name === "Publish the validated baseline");
  assert.ok(publish.with.name.includes("${{ steps.fonts.outputs.fonts }}"));
  assert.ok(publish.with.name.includes("${{ steps.baseline.outputs.render }}"));
  assert.ok(!publish.with.name.includes("${{ steps.baseline.outputs.image }}"));
  assert.ok(!publish.with.name.includes("${{ steps.baseline.outputs.sha }}"));
});

function git(cwd, args) {
  return execFileSync("git", ["-c", "user.email=ci@example.com", "-c", "user.name=ci", ...args], { cwd, encoding: "utf8" });
}

function commitFiles(root, files, message) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.join(root, path.dirname(name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", message]);
}

function renderWorkspace() {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "visual-render-"));
  mkdirSync(path.join(workspace, "base"));
  mkdirSync(path.join(workspace, "head"));
  git(workspace, ["init", "-q", path.join(workspace, "base")]);
  git(workspace, ["init", "-q", path.join(workspace, "head")]);
  commitFiles(path.join(workspace, "base"), {
    "src/app/page.tsx": "export default 1\n",
    "package.json": "{}\n",
    "docs/ci/17-visual-regression.md": "docs\n",
    "tests/harness.test.cjs": "tests\n",
    ".github/workflows/x.yml": "workflow\n",
    ".claude/rules.md": "agent\n",
  }, "app");
  commitFiles(path.join(workspace, "head"), { "src/app/page.tsx": "export default 1\n" }, "head");
  return workspace;
}

function renderFingerprint(workspace) {
  const output = path.join(workspace, "github-output");
  writeFileSync(output, "");
  const script = yaml.load(source(".github/workflows/visual-regression.yml")).jobs["visual-regression"].steps.find(step => step.id === "baseline").run;
  execFileSync("bash", ["-c", script], { cwd: workspace, env: { ...process.env, GITHUB_OUTPUT: output }, encoding: "utf8" });
  const lines = readFileSync(output, "utf8").trim().split("\n");
  return Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

test("the render fingerprint reuses screens across commits that cannot move a pixel and follows the app source", () => {
  const workspace = renderWorkspace();
  const base = path.join(workspace, "base");
  const first = renderFingerprint(workspace);
  assert.match(first.render, /^[0-9a-f]{16}$/);
  assert.equal(first.sha, git(base, ["rev-parse", "HEAD"]).trim());
  assert.equal(renderFingerprint(workspace).render, first.render, "the same tree must key the same");
  commitFiles(base, { "docs/ci/17-visual-regression.md": "docs changed\n", "tests/harness.test.cjs": "tests changed\n", ".github/workflows/x.yml": "workflow changed\n", ".claude/rules.md": "agent changed\n" }, "documentation only");
  assert.equal(renderFingerprint(workspace).render, first.render, "documentation, test, workflow and agent commits cannot change a screen");
  commitFiles(base, { "src/app/page.tsx": "export default 2\n" }, "app change");
  const changed = renderFingerprint(workspace);
  assert.notEqual(changed.render, first.render, "an app source change must miss the saved screens");
  commitFiles(base, { "public/logo.svg": "<svg/>\n" }, "new app asset");
  assert.notEqual(renderFingerprint(workspace).render, changed.render, "a new asset directory cannot ride a stale baseline");
});

test("an empty render source fails the job instead of keying every screen to one baseline", () => {
  const workspace = renderWorkspace();
  const base = path.join(workspace, "base");
  git(base, ["rm", "-rq", "src", "package.json"]);
  git(base, ["commit", "-qm", "no app source"]);
  assert.throws(() => renderFingerprint(workspace), /exit status 1|Command failed/);
});

function fontsStep(workflow, job) {
  return workflow.jobs[job].steps.find(step => step.id === "fonts");
}

function fontStage() {
  const root = mkdtempSync(path.join(os.tmpdir(), "visual-fonts-"));
  const fonts = path.join(root, "fonts");
  const config = path.join(root, "config");
  const bin = path.join(root, "bin");
  for (const directory of [fonts, path.join(config, "conf.d"), bin]) mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(fonts, "resolved.ttf"), "font-a");
  writeFileSync(path.join(config, "conf.d", "50-visual.conf"), "<fontconfig/>");
  writeFileSync(path.join(bin, "fc-match"), '#!/usr/bin/env bash\nif [ -n "$VISUAL_FC_EMPTY" ]; then exit 0; fi\nprintf \'%s\\n\' "$VISUAL_STAGE_FONTS/resolved.ttf"\n', { mode: 0o755 });
  return { root, fonts, config, bin };
}

function fingerprintFonts(stage, env = {}) {
  const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "visual-font-fingerprint.mjs")], {
    env: { ...process.env, ...env, PATH: `${stage.bin}${path.delimiter}${process.env.PATH}`, VISUAL_STAGE_FONTS: stage.fonts, VISUAL_FONTCONFIG_DIRS: stage.config },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || `exit ${result.status}`);
  return result.stdout.trim();
}

test("saved screens are reused across runner images by the fonts that rendered them, not by the image version", () => {
  const visualWorkflow = yaml.load(source(".github/workflows/visual-regression.yml"));
  const testsWorkflow = yaml.load(source(".github/workflows/ci-tests.yml"));
  const producer = visualWorkflow.jobs["visual-regression"].steps;
  const consumer = testsWorkflow.jobs["visual-compare"].steps;
  for (const steps of [producer, consumer]) {
    const install = steps.findIndex(step => step.name === "Install pinned Chromium and fonts once");
    const fonts = steps.findIndex(step => step.id === "fonts");
    const restore = steps.findIndex(step => step.id === "baseline-cache");
    assert.ok(install !== -1 && fonts !== -1 && restore !== -1);
    assert.ok(install < fonts, "the pinned fonts must be installed before they are fingerprinted");
    assert.ok(fonts < restore, "the fonts must be known before the saved screens are restored");
    assert.match(steps[install].run, /playwright install chromium/);
    assert.match(steps[install].run, /head\/package-lock\.json/);
    assert.doesNotMatch(steps[install].run, /@playwright\/test@\d/);
    assert.match(steps[install].run, /browser-font-cache\.mjs/);
    assert.doesNotMatch(steps[install].run, /apt-get/);
    assert.doesNotMatch(steps[install].run, /--with-deps/);
    assert.ok(!JSON.stringify(steps).includes("ImageVersion"), "the runner image version must not identify a baseline");
  }
  assert.equal(fontsStep(visualWorkflow, "visual-regression").run, fontsStep(testsWorkflow, "visual-compare").run, "producer and consumer must fingerprint the fonts the same way");
  assert.match(fontsStep(testsWorkflow, "visual-compare").run, /^node head\/scripts\/visual-font-fingerprint\.mjs >> "\$GITHUB_OUTPUT"$/);
  assert.ok(producer.find(step => step.id === "baseline-cache").with.key.includes("${{ steps.fonts.outputs.fonts }}"));
  assert.ok(consumer.find(step => step.id === "baseline-cache").with.key.includes("${{ steps.fonts.outputs.fonts }}"));
  assert.ok(consumer.find(step => step.id === "baseline-artifact").env.BASELINE_NAME.includes("${{ steps.fonts.outputs.fonts }}"));
});

test("saved screens follow the fonts Chromium resolves, so another runner image reuses them", () => {
  const stage = fontStage();
  try {
    const first = fingerprintFonts(stage);
    assert.match(first, /^fonts=[0-9a-f]{16}$/);
    assert.equal(fingerprintFonts(stage), first, "the same resolved fonts must key the same screens");
    writeFileSync(path.join(stage.fonts, "Extra-Unused.ttf"), "a font the screens never render with");
    assert.equal(fingerprintFonts(stage), first, "a font the new image ships but the screens never use must not force a rebuild");
    writeFileSync(path.join(stage.config, "conf.d", "50-visual.conf"), "<fontconfig><!--changed--></fontconfig>");
    assert.notEqual(fingerprintFonts(stage), first, "a fontconfig change must miss the saved screens");
    writeFileSync(path.join(stage.config, "conf.d", "50-visual.conf"), "<fontconfig/>");
    writeFileSync(path.join(stage.fonts, "resolved.ttf"), "font-b");
    assert.notEqual(fingerprintFonts(stage), first, "a changed font file must miss the saved screens");
  } finally {
    rmSync(stage.root, { recursive: true, force: true });
  }
});

test("a fontconfig that resolves nothing fails the job instead of keying every image alike", () => {
  const stage = fontStage();
  try {
    assert.throws(() => fingerprintFonts(stage, { VISUAL_FC_EMPTY: "1" }), /resolved no font file/);
    rmSync(path.join(stage.fonts, "resolved.ttf"));
    assert.throws(() => fingerprintFonts(stage), /not readable/);
  } finally {
    rmSync(stage.root, { recursive: true, force: true });
  }
});

test("paired lifecycle resets each schema, seeds both from the same harness, builds sequentially and never updates head snapshots", async () => {
  const { captureArguments, assertLocalCi } = await runner;
  assert.ok(captureArguments("base").includes("--update-snapshots=all"));
  assert.ok(captureArguments("head").includes("--update-snapshots=none"));
  assert.throws(() => captureArguments("other"));
  const env = { GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: "/workspace", RUNNER_TEMP: "/temp", DATABASE_URL: "postgresql://127.0.0.1/db", REDIS_URL: "redis://localhost" };
  assert.doesNotThrow(() => assertLocalCi(env));
  assert.throws(() => assertLocalCi({ ...env, GITHUB_ACTIONS: "false" }));
  assert.throws(() => assertLocalCi({ ...env, DATABASE_URL: "postgresql://external.invalid/db" }));
  assert.throws(() => assertLocalCi({ ...env, REDIS_URL: "redis://external.invalid" }));
  const code = source("scripts/visual-regression-ci.mjs");
  const loop = code.slice(code.indexOf('for (const phase of ["base", "head"])', code.indexOf("async function main")));
  const steps = ['["npm", "ci"', '["npx", "prisma", "generate"]', '"DROP SCHEMA public CASCADE; CREATE SCHEMA public;"', 'redis.flushdb()', '["npx", "prisma", "migrate", "deploy"]', '["node", "scripts/seed-browser-smoke.mjs", "--visual"]', 'await buildArguments(root)', 'await startServer(', '...captureArguments(phase)', 'await stop()'];
  let previous = -1;
  for (const step of steps) { const index = loop.indexOf(step); assert.ok(index > previous, step); previous = index; }
  assert.match(code, /cp\(path\.join\(head, "e2e\/visual"\), path\.join\(base, "e2e\/visual"\)/);
  assert.match(code, /cp\(path\.join\(head, "scripts\/seed-browser-smoke\.mjs"\), path\.join\(base, "scripts\/seed-browser-smoke\.mjs"\)/);
  assert.match(code, /VISUAL_SNAPSHOT_DIR: expected/);
  assert.match(code, /report\.stats\?\.expected !== 10/);
  assert.match(code, /"premerge-local-search\.mjs"|"scripts\/premerge-local-search\.mjs"/);
});

test("capture config has exactly two DPR1 Chromium viewports and strict non-updating screenshot defaults", () => {
  const config = loadConfig();
  assert.equal(config.workers, 1);
  assert.equal(config.retries, 0);
  assert.equal(config.updateSnapshots, "none");
  assert.equal(config.snapshotPathTemplate, "/expected/{projectName}/{arg}{ext}");
  assert.equal(JSON.stringify(config.projects.map(project => project.use.viewport)), JSON.stringify([{ width: 1440, height: 900 }, { width: 390, height: 844 }]));
  assert.equal(config.projects[1].use.isMobile, true);
  assert.equal(config.projects[1].use.hasTouch, true);
  assert.equal(config.use.browserName, "chromium");
  assert.equal(config.use.deviceScaleFactor, 1);
  assert.equal(config.use.actionTimeout, 15_000);
  assert.equal(config.use.navigationTimeout, 15_000);
  assert.equal(config.use.timezoneId, "UTC");
  assert.equal(config.use.locale, "en-US");
  assert.equal(config.use.reducedMotion, "reduce");
  assert.equal(config.use.trace, "retain-on-failure");
  for (const option of ["video", "screenshot"]) assert.equal(config.use[option], "off");
  assert.equal(JSON.stringify(config.expect.toHaveScreenshot), JSON.stringify({ animations: "disabled", caret: "hide", scale: "css", maxDiffPixelRatio: 0.01, threshold: 0.2 }));
});

test("five full-viewport screens use real theme/time, cached ticket navigation, loaded assets and three stable geometry samples without masks", () => {
  const spec = source("e2e/visual/visual.spec.ts");
  assert.match(spec, /const screens = \['board', 'task-detail', 'comment-box', 'ctrl-j', 'inbox'\]/);
  assert.match(spec, /page\.clock\.setFixedTime\(new Date\(fixture\.visualNow\)\)/);
  assert.match(spec, /addCookies\(\[\{ name: 'theme', value: 'porcelain'/);
  assert.match(spec, /toHaveAttribute\('data-theme', 'porcelain'\)/);
  assert.match(spec, /searchParams\.set\('realtime', 'off'\)/);
  assert.match(spec, /const card = await board\(page\)\s+const cardBox = \(await card\.boundingBox\(\)\)!\s+const clickPoint = \{ x: cardBox\.width \/ 2, y: cardBox\.height - 8 \}\s+await card\.click\(\{ position: clickPoint \}\)/);
  assert.match(spec, /expect\(hovercardAnchorsUnderClick, 'the card click point must not land on a hover card anchor of the opened ticket'\)\.toBe\(0\)/);
  assert.match(spec, /expect\(page\.getByRole\('dialog'\), 'no popup may cover the ticket'\)\.toHaveCount\(0\)/);
  assert.match(spec, /thread\.getByTestId\('ticket-comment'\)\s+await expect\(comments, 'both seeded comments must be mounted'\)\.toHaveCount\(2\)/);
  assert.match(spec, /document\.fonts\.ready/);
  assert.match(spec, /image\.decode\(\)/);
  assert.match(spec, /equalSamples >= 3/);
  assert.match(spec, /const SETTLE_JUMP_WARNING_PX = 20/);
  assert.match(spec, /largestJump\.pixels > SETTLE_JUMP_WARNING_PX\) \{[\s\S]*?annotations\.push\(\{ type: 'warning', description \}\)[\s\S]*?::warning title=/);
  assert.match(spec, /getByTestId\('ticket-comment'\)\.filter\(\{ hasText: 'Last layout lock comment' \}\)/);
  assert.match(spec, /expect\(lastComment, 'exactly one last seeded comment in the ticket thread'\)\.toHaveCount\(1\)/);
  assert.match(spec, /expect\(page\.getByTestId\('comment-composer'\), 'one desktop or phone composer'\)\.toHaveCount\(1\)/);
  assert.match(spec, /lastComment\.evaluate\(comment => comment\.scrollIntoView\(\{ behavior: 'instant', block: 'center' \}\), undefined, \{ timeout: 15_000 \}\)/);
  assert.match(spec, /if \(testInfo\.project\.name === 'desktop'\) \{\s+await composer\.evaluate\(element => element\.scrollIntoView\(\{ behavior: 'instant', block: 'nearest' \}\), undefined, \{ timeout: 15_000 \}\)/);
  assert.match(spec, /expect\(lastComment, 'last seeded comment must remain in viewport after scrolling'\)\.toBeInViewport\(\{ timeout: 15_000 \}\)/);
  assert.match(spec, /expect\(composer, 'comment composer must be in viewport after scrolling'\)\.toBeInViewport\(\{ timeout: 15_000 \}\)/);
  for (const step of ['open seeded ticket with its comments', 'scroll last seeded comment and composer into view', 'assets loaded and landmark geometry settled', 'desktop composer follows the last seeded comment']) {
    assert.ok(spec.includes(`test.step('${step}'`));
  }
  assert.equal((spec.match(/\}, \{ timeout: 15_000 \}\)/g) || []).length, 5);
  assert.ok(spec.includes("test.step('page height settles before scrolling to the last comment'"));
  assert.doesNotMatch(spec, /scrollIntoViewIfNeeded|parent\.scrollTop|scrollingElement|ticket-comment'\)\.last\(\)|data-task-composer-slot/);
  assert.match(spec, /keyboard\.press\('Control\+j'\)/);
  assert.match(spec, /readFileSync\(path\.join\(__dirname, '\.\.\/\.\.\/src\/lib\/firstScreen\/inboxZero\.ts'\)/);
  assert.match(spec, /page\.route\(url => rewardImageUrls\.some\(image => url\.href\.includes\(image\) \|\| url\.href\.includes\(encodeURIComponent\(image\)\)\), route => route\.fulfill\(\{/);
  assert.ok(spec.indexOf('page.route(') < spec.indexOf("navigate(page, '/inbox')"));
  assert.match(spec, /navigate\(page, '\/inbox'\)/);
  assert.match(spec, /getByAltText\('Inbox zero reward background'\)/);
  assert.match(spec, /image\.complete\)/);
  assert.ok(spec.indexOf('image.complete)') < spec.indexOf('toHaveScreenshot('));
  assert.match(spec, /image\.currentSrc && image\.naturalWidth > 0/);
  assert.match(spec, /toHaveScreenshot\(`\$\{screen\}\.png`\)/);
  assert.doesNotMatch(spec, /mask:|clip:|fullPage:|networkidle|withRealtime|\.fill\(|\.submit\(/);
  assert.ok(spec.indexOf('toHaveScreenshot(') < spec.indexOf('desktop composer must follow'));
  assert.match(spec, /toBeGreaterThanOrEqual\(lastCommentBox!\.y \+ lastCommentBox!\.height\)/);
});

test("visual seed fixes visible identity/timestamps/avatars but retains real-time auth expiry and ordinary smoke behavior", async () => {
  const visual = await seed(true);
  const ordinary = await seed(false);
  const user = visual.calls.find(call => call.model === "user").data;
  assert.equal(user.displayName, "Visual regression user");
  assert.equal(user.email, "visual-user@example.invalid");
  assert.equal(user.photoURL, null);
  assert.equal(user.joinedAt.toISOString(), "2026-10-01T12:00:00.000Z");
  const task = visual.calls.find(call => call.model === "task").data;
  assert.equal(task.createdAt.toISOString(), "2026-10-01T12:00:00.000Z");
  assert.equal(task.updatedAt.toISOString(), "2026-10-01T12:00:00.000Z");
  const comments = visual.calls.find(call => call.model === "comment").data;
  assert.equal(comments[0].createdAt.toISOString(), "2026-10-01T11:58:00.000Z");
  assert.equal(comments[1].createdAt.toISOString(), "2026-10-01T11:59:00.000Z");
  const fixture = visual.writes.get("card-fixture.json").body;
  assert.equal(fixture.visualNow, "2026-10-01T12:00:00Z");
  assert.match(fixture.boardPath, /^\/project\?id=\d+&surface=board$/);
  const registry = new Set(readdirSync(path.join(__dirname, "../src/lib/flags/definitions")).filter(name => name !== "index.generated.ts").map(name => path.basename(name, ".ts")));
  const seededFlags = Object.keys(fixture.flags);
  assert.ok(seededFlags.length > 0);
  assert.deepEqual(seededFlags.filter(key => !registry.has(key)), []);
  const state = visual.writes.get("smoke-state.json");
  assert.equal(state.options.mode, 0o600);
  assert.ok(state.body.cookies[0].expires > Date.now() / 1000);
  assert.ok(state.body.cookies[0].expires < Date.now() / 1000 + 3601);
  const normalUser = ordinary.calls.find(call => call.model === "user").data;
  assert.equal(normalUser.displayName, "Browser smoke user");
  assert.match(normalUser.email, /^browser-smoke-42-1-random-run@example.invalid$/);
  assert.ok(!("photoURL" in normalUser));
  assert.ok(!("joinedAt" in normalUser));
  assert.ok(!("createdAt" in ordinary.calls.find(call => call.model === "task").data));
  assert.ok(!("visualNow" in ordinary.writes.get("card-fixture.json").body));
  assert.ok(!("boardPath" in ordinary.writes.get("card-fixture.json").body));
  assert.ok(!("searchRows" in ordinary.writes.get("card-fixture.json").body));
});

test("failure summaries enumerate failed viewport/screens, including skipped and timed-out captures", async () => {
  const { failedScreens } = await runner;
  const report = { suites: [{ suites: [{ specs: [
    { title: "board", tests: [{ projectName: "desktop", status: "expected" }] },
    { title: "task-detail", tests: [{ projectName: "desktop", status: "unexpected" }] },
    { title: "inbox", tests: [{ projectName: "phone", status: "skipped" }] },
  ] }] }] };
  assert.deepEqual(failedScreens(report), ["desktop: task-detail", "phone: inbox"]);
  assert.deepEqual(failedScreens({ suites: [] }), []);
});

test.after(() => console.log("visual regression tests passed"));
