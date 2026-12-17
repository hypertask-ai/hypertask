import { strict as assert } from "node:assert";
import { test } from "node:test";
import landing from "./landing-check.cjs";

const { isSignInPath, isStaleSignInLanding } = landing;

test("requested sign-in pages landing on the same page are allowed", () => {
  for (const [requested, landed] of [
    ["https://app.hypertask.ai/login", "https://app.hypertask.ai/login"],
    ["https://app.hypertask.ai/sign-in", "https://app.hypertask.ai/sign-in/"],
    ["https://app.hypertask.ai/signin", "https://app.hypertask.ai/signin"],
  ]) {
    assert.equal(isStaleSignInLanding(requested, landed), false, `${requested} -> ${landed}`);
  }
});

test("requested non-sign-in pages bounced to sign-in always fail", () => {
  for (const [requested, landed] of [
    ["https://app.hypertask.ai/my-tasks", "https://app.hypertask.ai/login?returnTo=%2Fmy-tasks"],
    ["https://app.hypertask.ai/project?id=7049", "https://app.hypertask.ai/sign-in"],
    ["http://127.0.0.1:3000/project?id=7049", "http://127.0.0.1:3000/login"],
  ]) {
    assert.equal(isStaleSignInLanding(requested, landed), true, `${requested} -> ${landed}`);
  }
});

test("a requested sign-in page that redirects to a different path is left to the redirect check", () => {
  assert.equal(isStaleSignInLanding("https://app.hypertask.ai/login/agent", "https://app.hypertask.ai/login?returnTo=%2Flogin%2Fagent"), false);
});

test("sign-in detection reads the pathname only", () => {
  assert.equal(isSignInPath("https://app.hypertask.ai/login/agent"), true);
  assert.equal(isSignInPath("https://app.hypertask.ai/oauth/login?returnTo=%2Finbox"), true);
  assert.equal(isSignInPath("https://app.hypertask.ai/project?returnTo=%2Flogin"), false);
  assert.equal(isSignInPath("https://app.hypertask.ai/relogin"), false);
});
