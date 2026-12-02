const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const load = () => import("../scripts/pstack-verifier.mjs");

function fakeGh(bin, body, fail) {
  fs.mkdirSync(bin, { recursive: true });
  const payload = path.join(bin, "payload");
  fs.writeFileSync(payload, body);
  const script = fail ? `#!/bin/sh\necho boom >&2\nexit 1\n` : `#!/bin/sh\ncat "${payload}"\n`;
  fs.writeFileSync(path.join(bin, "gh"), script, { mode: 0o755 });
  return bin;
}

function withFakeGh(t, bin, run) {
  const oldPath = process.env.PATH, oldToken = process.env.GH_TOKEN;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.GH_TOKEN = "test-token";
  t.after(() => {
    process.env.PATH = oldPath;
    process.env.GH_TOKEN = oldToken;
    fs.rmSync(bin, { recursive: true, force: true });
  });
  return run();
}

test("gh returns a response larger than the former 1MB default buffer intact", async (t) => {
  const { gh } = await load();
  const body = JSON.stringify({ sha: "a".repeat(40), tree: "x".repeat(2 * 1024 * 1024) });
  const bin = fakeGh(fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9786-large-")), body, false);
  await withFakeGh(t, bin, () => {
    const out = gh(["api", "repos/o/r/commits/x"]);
    assert.equal(out, body);
    const parsed = JSON.parse(out);
    assert.equal(parsed.sha, "a".repeat(40));
    assert.equal(parsed.tree.length, 2 * 1024 * 1024);
  });
});

test("a nonzero gh exit stays a failure with its stderr", async (t) => {
  const { gh } = await load();
  const bin = fakeGh(fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9786-fail-")), "", true);
  await withFakeGh(t, bin, () => {
    assert.throws(() => gh(["api", "repos/o/r"]), /boom/);
  });
});
