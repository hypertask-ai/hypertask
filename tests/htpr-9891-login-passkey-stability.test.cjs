const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9891-login-passkey-stability";
const read = (file) => {
  const full = path.join(root, file);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
};

test("flag is an EVERYONE bugfix with a small release risk", () => {
  const source = read(`src/lib/flags/definitions/${FLAG}.ts`);
  assert.match(source, new RegExp(`"${FLAG}"`));
  assert.match(source, /kind: "bugfix"/);
  assert.match(source, /defaultMode: "EVERYONE"/);
  assert.match(source, /shippedOn: "2026-12-03"/);
  assert.match(source, /risk: "small"/);
});

test("login page reads the flag on the server so logged-out visitors get it at first paint", () => {
  const page = read("src/app/login/page.tsx");
  assert.match(page, /passkeyFromFirstPaint = await isFeatureEnabled\(HTPR_9891_LOGIN_PASSKEY_STABILITY_FLAG, userId \?\? 0\)/);
  assert.match(page, /<LoginComponent boatDevModel agentCodeSignIn=\{agentCodeSignIn\} passkeyFromFirstPaint=\{passkeyFromFirstPaint\} \/>/);
  assert.match(page, /<LoginComponent passkeyFromFirstPaint=\{passkeyFromFirstPaint\} \/>/);
  assert.doesNotMatch(page, /useFlag/);
});

test("both login layouts pass the server flag to LoginMiddle", () => {
  const login = read("src/app/login/LoginComponent.tsx");
  const passes = login.match(/<LoginMiddle [^>]*passkeyFromFirstPaint=\{passkeyFromFirstPaint\}[^>]*\/>/g) ?? [];
  assert.equal(passes.length, 2);
});

test("passkey button renders on first paint with the flag on and keeps the late check otherwise", () => {
  const middle = read("src/app/login/LoginMiddle.tsx");
  assert.match(middle, /const \[isPasskeySupported, setIsPasskeySupported\] = useState\(passkeyFromFirstPaint\);/);
  assert.match(middle, /passkeyFromFirstPaint = false \}: LoginMiddleProps/);
  assert.match(middle, /setIsPasskeySupported\(\s*typeof window !== "undefined" && !!window\.PublicKeyCredential,\s*\);/);
  assert.equal(middle.match(/\{isPasskeySupported && !isAppShell && \(/g)?.length, 2);
});
