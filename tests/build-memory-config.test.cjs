const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");

const source = readFileSync(path.join(__dirname, "..", "next.config.js"), "utf8");

for (const smoke of [false, true]) {
  for (const [posthog, webpack] of [[false, false], [false, true], [true, false], [true, true]]) {
    test(`build memory limits survive smoke=${smoke}, PostHog=${posthog} and webpack=${webpack}`, async (t) => {
      const previous = { WEBPACK: process.env.WEBPACK, TURBOPACK: process.env.TURBOPACK };
      t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      });
      process.env.WEBPACK = webpack ? "1" : "0";
      process.env.TURBOPACK = webpack ? "0" : "1";
      const configModule = { exports: {} };
      let wrapped = false;
      const env = {
        BUILD_ID: "build-memory-test",
        CORE_APP_SMOKE: String(smoke),
        ...(posthog ? {
          POSTHOG_PERSONAL_API_KEY: "test-only",
          POSTHOG_SERVER_PROJECT_ID: "test-project",
        } : {}),
      };
      const configRequire = (specifier) => {
        if (specifier === "node:child_process") return { execFileSync: (_node, args, options) => {
          assert.deepEqual(args, ["scripts/generate-flag-index.mjs"]);
          assert.equal(options.cwd, path.resolve(__dirname, ".."));
        } };
        if (["@next/bundle-analyzer", "next-pwa"].includes(specifier)) {
          return () => (config) => config;
        }
        if (specifier === "./scripts/build-memory-plugin.cjs") {
          return require("../scripts/build-memory-plugin.cjs");
        }
        assert.equal(specifier, "@posthog/nextjs-config");
        return {
          withPostHogConfig(config, options) {
            wrapped = true;
            assert.equal(options.sourcemaps.enabled, true);
            return require("@posthog/nextjs-config").withPostHogConfig({
              ...config,
              env: { ...config.env, POSTHOG_RELEASE_ID: "build-memory-test-release" },
            }, options);
          },
        };
      };
      configRequire.resolve = createRequire(path.join(__dirname, "..", "next.config.js")).resolve;
      new Function("require", "module", "process", "__dirname", source)(
        configRequire, configModule, { env, execPath: process.execPath }, path.resolve(__dirname, ".."),
      );
      const config = typeof configModule.exports === "function"
        ? await configModule.exports("phase-production-build", { defaultConfig: {} })
        : configModule.exports;
      assert.equal(wrapped, posthog);
      if (posthog) assert.equal(config.env.POSTHOG_RELEASE_ID, "build-memory-test-release");
      assert.equal(config.experimental.webpackBuildWorker, true);
      assert.equal(config.experimental.webpackMemoryOptimizations, true);
      assert.notEqual(config.experimental.agentUpgrade, false);
      assert.equal(typeof config.webpack, "function");
      assert.equal(config.turbopack.resolveAlias["vfile-message"], path.resolve(__dirname, "..", "src/lib/vendor/vfile-message.ts"));
      assert.equal(config.experimental.cpus, 1);
      assert.equal(config.experimental.turbopackMemoryEviction, "full");
      assert.equal(config.experimental.parallelServerBuildTraces, smoke);
      assert.equal(config.experimental.parallelServerCompiles, undefined);
      assert.equal(config.productionBrowserSourceMaps, true);
      assert.deepEqual(config.outputFileTracingExcludes, posthog && webpack ? { "*": [".next/server/**/*.map"] } : undefined);
      assert.deepEqual(config.serverExternalPackages, [
        "isomorphic-dompurify", "jsdom", "pusher", "aws-sdk",
        "stripe", "posthog-node", "@modelcontextprotocol/sdk", "mcp-handler",
        "evlog",
      ]);
      const productionCache = {
        cache: { type: "filesystem", maxMemoryGenerations: Infinity },
        resolve: { alias: {} },
      };
      config.webpack(productionCache, { dev: false });
      assert.equal(productionCache.cache, false);
      assert.ok(productionCache.plugins.some(plugin => plugin.constructor.name === "BuildMemoryPlugin"));
      const developmentCache = {
        cache: { type: "filesystem", maxMemoryGenerations: Infinity },
        resolve: { alias: {} },
      };
      config.webpack(developmentCache, { dev: true });
      assert.equal(developmentCache.cache.maxMemoryGenerations, Infinity);
      assert.equal(developmentCache.plugins?.some(plugin => plugin.constructor.name === "BuildMemoryPlugin") ?? false, false);
    });
  }
}

test("production webpack keeps no filesystem cache to flush at the end of a compile", () => {
  assert.match(
    source,
    /if \(!options\.dev\) \{\s*config\.cache = false;\s*\}/,
    "production webpack must not keep a filesystem cache: flushing it held 2.6 GB more than the compile " +
      "in the server worker and OOM-killed every production deployment since 2026-11-23 (HTPR-8459)",
  );
});

test("production builds keep Next's security advisory check enabled on a patched Next", () => {
  assert.doesNotMatch(
    source,
    /agentUpgrade\s*:\s*false/,
    "next.config.js must not disable Next's build-time security advisory check (HTPR-9654)",
  );
  const lock = JSON.parse(readFileSync(path.join(__dirname, "..", "package-lock.json"), "utf8"));
  const version = lock.packages?.["node_modules/next"]?.version;
  assert.equal(typeof version, "string", "package-lock.json records the installed next version");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  assert.ok(match, `next version ${version} parses as major.minor.patch`);
  const [major, minor, patch] = match.slice(1).map(Number);
  const fixed = [16, 4, 5];
  const isFixed =
    major > fixed[0] ||
    (major === fixed[0] &&
      (minor > fixed[1] || (minor === fixed[1] && patch >= fixed[2])));
  assert.ok(isFixed, `next ${version} must be at least 16.4.5 for GHSA-mfr8-8qww-v76h`);
});

test("production build heap cap leaves half the build machine for native memory", () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  const cap = /--max-old-space-size=(\d+)/.exec(pkg.scripts.build);
  assert.ok(cap, "the production build sets a heap cap");
  const VERCEL_STANDARD_MACHINE_MB = 8192;
  assert.ok(
    Number(cap[1]) <= VERCEL_STANDARD_MACHINE_MB / 2,
    `heap cap ${cap[1]} MB must stay within half of the ${VERCEL_STANDARD_MACHINE_MB} MB build machine, ` +
      "or the parent Next process, native webpack memory and the page worker run the container out of memory " +
      "(YPER4-957)",
  );
  const MEASURED_HEAP_MB = 3840;
  assert.equal(
    Number(cap[1]),
    MEASURED_HEAP_MB,
    `heap cap ${cap[1]} MB must be ${MEASURED_HEAP_MB}: ` +
      "4000 MB with webpack cache generations still in RAM OOM-killed six production builds in 24h (HYCI-224). " +
      "HYCI-220 sets maxMemoryGenerations=0 so the worker no longer holds every cache generation in memory. " +
      "3840 MB leaves 4352 MiB for native memory on the 8192 MiB machine and stays above the 3080 MB V8 peak " +
      "measured at HYCI-184 once the disk-cache fix is live. " +
      "If production logs \"Reached heap limit\", the paid Enhanced Build Machine is Valentin's decision.",
  );
});

test("production build names the builder the heap cap bounds", () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.match(
    pkg.scripts.build,
    /next build --webpack\b/,
    "the build script must name --webpack: --max-old-space-size caps the V8 heap only, and Turbopack's Rust " +
      "side ignores it, so an implicit builder OOM-kills the 8 GB build container instead of failing with a " +
      "heap error (HYCI-61)",
  );
});

test("production build caps webpack parallelism at one module build", () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  const parallelism = /NEXT_WEBPACK_PARALLELISM=(\d+)/.exec(pkg.scripts.build);
  assert.ok(
    parallelism,
    "the build script must cap webpack parallelism: webpack defaults it to 100 concurrent module builds, and " +
      "each concurrent SWC transform holds native memory outside the V8 heap cap, so the 8 GB build container is " +
      "OOM-killed while the heap is still inside its own cap (HTPR-8342)",
  );
  const VERCEL_STANDARD_MACHINE_CORES = 4;
  const MEASURED_SAFE_PARALLELISM = 1;
  assert.ok(
    Number(parallelism[1]) <= MEASURED_SAFE_PARALLELISM,
    `webpack parallelism ${parallelism[1]} must stay at ${MEASURED_SAFE_PARALLELISM}: two module builds at once ` +
      `still OOM-killed production builds of the 8 GB / ${VERCEL_STANDARD_MACHINE_CORES} vCPU ` +
      "build machine on 2026-11-03 (HTPR-8458)",
  );
});

const ciWorkflowSource = readFileSync(path.join(__dirname, "..", ".github", "workflows", "ci-tests.yml"), "utf8");
const productionBuildJob = (() => {
  const start = ciWorkflowSource.indexOf("  production-build:\n");
  assert.ok(start > 0, "no production-build job: production is then the first place the shipped build runs");
  const end = ciWorkflowSource.indexOf("\n  ci-tests:\n", start);
  assert.ok(end > start, "cannot read the production-build job");
  return ciWorkflowSource.slice(start, end);
})();

test("a pull request runs the production build before it can merge", () => {
  assert.match(
    productionBuildJob,
    /if: github\.event_name == 'pull_request'/,
    "the production build must run on pull requests, not only on the production push",
  );
  assert.match(
    productionBuildJob,
    /timeout --signal=KILL 40m npm run build/,
    "the job must run the production command `npm run build`, the same command a developer runs locally",
  );
  assert.doesNotMatch(
    productionBuildJob,
    /NODE_OPTIONS|max-old-space-size/,
    "the job must not raise the heap cap: the production cap lives in package.json and a raised cap hides the OOM",
  );
  const summary = ciWorkflowSource.slice(ciWorkflowSource.indexOf("\n  ci-tests:\n"));
  assert.match(
    summary,
    /\n    needs: \[ci-prepare, ci-checks, ci-test, ci-fixtures, production-build, production-cli-parity\]/,
    "the required ci-tests summary must need production-build, or a red build is not a red check",
  );
});

test("the production build runs inside the production machine's limits", () => {
  assert.match(productionBuildJob, /--memory 8g\b/, "the container must cap memory at the production machine's 8 GB");
  assert.match(productionBuildJob, /--memory-swap 8g\b/, "swap must stay off, as it is on the build machine");
  assert.match(productionBuildJob, /--cpus 4\b/, "the container must cap the cores the build machine has");
});

test("the production build job starts no unused services and generates code only once", () => {
  assert.doesNotMatch(
    productionBuildJob,
    /\n    services:\n/,
    "the build connects to no database, Redis or Soketi, so service containers only slow every pull request (HTPR-11060)",
  );
  assert.doesNotMatch(
    productionBuildJob,
    /Generate the client and flag index|prisma generate|flags:generate/,
    "`npm run build` already generates the Prisma client and next.config.js the flag index (HTPR-11060)",
  );
});
