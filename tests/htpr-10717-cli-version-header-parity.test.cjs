const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { NextRequest } = require("next/server");
const { loadModule, root } = require("./helpers/loadModule.cjs");
const { cliPackage, latestCliRelease } = require("../config/parity/contract.json");

function loadProxy(stubs = {}) {
  return loadModule("src/proxy.ts", {
    "./utils/edgeHelpers": { isValidUser: () => ({ isValid: false, user: null }) },
    "./utils/serverActions": { isMobileDevice: () => false },
    "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
    "@/lib/auth/sessionEdge": { verifySessionEdge: async () => null },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "none" }) },
    "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
    ...stubs,
  }).default;
}

async function servedVersion(proxy, route) {
  const request = new NextRequest(`https://app.hypertask.ai${route}`, {
    headers: { Authorization: "Bearer fixture" },
  });
  return (await proxy(request)).headers.get("x-cli-latest-version");
}

test("agent API responses serve the native CLI release, never the npm wrapper version", async () => {
  const proxy = loadProxy();
  for (const route of ["/api/mcp/projects", "/api/v1", "/api/v1/tasks"]) {
    const version = await servedVersion(proxy, route);
    assert.equal(version, latestCliRelease.version, route);
    assert.notEqual(version, cliPackage.version, route);
    assert.doesNotMatch(version, /^[12]\./, route);
  }
});

test("the served version follows the native release when it moves, not the npm wrapper", async () => {
  const proxy = loadProxy({
    "../config/parity/contract.json": {
      default: { cliPackage: { version: "2.0.10" }, latestCliRelease: { version: "9.8.7" } },
    },
  });
  assert.equal(await servedVersion(proxy, "/api/mcp/projects"), "9.8.7");
});

test("only the pinned version and its exact next patch are accepted", async () => {
  const { isPinnedOrNextPatch } = await import("../scripts/parity-cli-version.mjs");
  for (const [pinned, candidate] of [
    ["2.0.10", "2.0.10"],
    ["2.0.10", "2.0.11"],
    ["2.0.9", "2.0.10"],
  ]) {
    assert.equal(isPinnedOrNextPatch(pinned, candidate), true, `${pinned} -> ${candidate}`);
  }
  for (const candidate of [
    "2.0.9", "2.0.12", "2.1.0", "2.1.10", "2.1.11", "3.0.0", "3.0.11", "1.10.2",
    "v2.0.11", "2.0.11-beta.1", "2.0.11+build", "2.0.011", "2.0", "2.0.11.0",
    " 2.0.11", "2.0.11\n2.0.10", "latest", "", undefined, null,
  ]) {
    assert.equal(isPinnedOrNextPatch("2.0.10", candidate), false, JSON.stringify(candidate));
  }
  for (const pinned of ["", undefined, "latest", "^2.0.10"]) {
    assert.equal(isPinnedOrNextPatch(pinned, "2.0.10"), false, JSON.stringify(pinned));
  }
});

test("the command exits non-zero for a version outside the allowance", () => {
  const run = (...versions) =>
    spawnSync(process.execPath, ["scripts/parity-cli-version.mjs", ...versions], {
      cwd: root,
      encoding: "utf8",
    });
  assert.equal(run("2.0.10", "2.0.11").status, 0);
  const rejected = run("2.0.10", "2.0.12");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /2\.0\.12 is neither the pinned 2\.0\.10/);
  assert.equal(run("2.0.10", "").status, 1);
  assert.equal(run().status, 1);
});

test("the next-patch allowance never reaches the trusted pull request check", () => {
  const read = (file) => fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
  const trusted = read("parity-contract-trusted.yml");
  assert.doesNotMatch(trusted, /parity-cli-version/);
  assert.match(trusted, /\[ "\$CONTRACT_VERSION" != "\$TRUSTED_CLI_VERSION" \]/);

  const source = yaml.load(read("ci-tests.yml")).jobs["production-cli-parity"].steps
    .map((step) => step.run ?? "")
    .join("\n");
  assert.match(source, /if \[ "\$CONTRACT_VERSION" != "\$TRUSTED_CLI_VERSION" \]; then/);
  assert.equal(source.split("$LATEST_VERSION").length - 1, 2);
  assert.match(source, /releases\/download\/v\$\{TRUSTED_CLI_BINARY_VERSION\}\//);
});
