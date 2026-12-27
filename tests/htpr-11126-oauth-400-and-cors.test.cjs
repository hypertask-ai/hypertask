const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-11126-oauth-input-cors";
const ORIGIN = "https://app.hypertask.ai";
const REDIRECT = "http://localhost/";
const TOKEN_FIELDS = { grant_type: "authorization_code", code: "x", client_id: "x", redirect_uri: REDIRECT, code_verifier: "x" };
const AUTHORIZE_FIELDS = { response_type: "code", client_id: "x", redirect_uri: REDIRECT, code_challenge: "x", code_challenge_method: "S256" };

function loadRoute(name, enabled) {
  const lookup = async ({ where }) => {
    if (Object.values(where).some((value) => String(value).includes("\0"))) {
      throw new Error("invalid byte sequence for encoding UTF8: 0x00");
    }
    return null;
  };
  return loadModule(`src/app/oauth/${name}/route.ts`, {
    "@/lib/flags": { isFeatureEnabled: async (key) => key === FLAG && enabled },
    "@/lib/prisma": {
      default: {
        oAuthAuthorizationCode: { findUnique: lookup },
        oAuthClient: { findUnique: lookup, create: async ({ data }) => data },
        oAuthRefreshToken: { findUnique: lookup },
      },
    },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/managementKeyTeamScope": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/analyticsIntents": {},
    "@/lib/auth/session": {},
    "@/lib/auth/devicePairingCookie": {},
    "@/lib/oauth/consent": {},
    "@/lib/signedRedirectToken": {},
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
  });
}

function jsonPost(name, body) {
  return new NextRequest(`${ORIGIN}/oauth/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function formPost(name, fields) {
  return new NextRequest(`${ORIGIN}/oauth/${name}`, { method: "POST", body: new URLSearchParams(fields) });
}

function authorizeGet(fields) {
  return new NextRequest(`${ORIGIN}/oauth/authorize?${new URLSearchParams(fields)}`);
}

async function assertInvalidRequest(response) {
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, "invalid_request");
  assert.ok(body.error_description);
}

for (const name of ["token", "revoke"]) {
  test(`POST /oauth/${name} answers a JSON body with 400 invalid_request`, async () => {
    await assertInvalidRequest(await loadRoute(name, true).POST(jsonPost(name, {})));
    assert.equal((await loadRoute(name, false).POST(jsonPost(name, {}))).status, 500);
  });
}

for (const body of [null, [], "text", 7]) {
  test(`POST /oauth/register answers a ${JSON.stringify(body)} body with 400 invalid_request`, async () => {
    await assertInvalidRequest(await loadRoute("register", true).POST(jsonPost("register", body)));
  });
}

for (const fields of [
  { ...TOKEN_FIELDS, code: "\0" },
  { grant_type: "refresh_token", refresh_token: "x", client_id: "\0" },
]) {
  test(`POST /oauth/token answers a NUL byte in a ${fields.grant_type} request with 400 invalid_request`, async () => {
    await assertInvalidRequest(await loadRoute("token", true).POST(formPost("token", fields)));
    assert.equal((await loadRoute("token", false).POST(formPost("token", fields))).status, 500);
  });
}

test("GET /oauth/authorize answers a NUL byte with 400 invalid_request", async () => {
  const fields = { ...AUTHORIZE_FIELDS, client_id: "\0" };
  await assertInvalidRequest(await loadRoute("authorize", true).GET(authorizeGet(fields)));
  assert.equal((await loadRoute("authorize", false).GET(authorizeGet(fields))).status, 500);
});

for (const name of ["token", "register"]) {
  test(`OPTIONS /oauth/${name} allows browser clients from any origin`, async () => {
    const response = await loadRoute(name, true).OPTIONS();
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("access-control-allow-methods"), /\bPOST\b/);
    assert.match(response.headers.get("access-control-allow-headers"), /\bContent-Type\b/);
    assert.equal(response.headers.get("access-control-allow-credentials"), null);

    const off = await loadRoute(name, false).OPTIONS();
    assert.equal(off.status, 204);
    assert.equal(off.headers.get("access-control-allow-origin"), null);
  });
}

test("POST /oauth/token sends open CORS headers on errors", async () => {
  const response = await loadRoute("token", true).POST(formPost("token", TOKEN_FIELDS));
  assert.equal((await response.json()).error, "invalid_grant");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const off = await loadRoute("token", false).POST(formPost("token", TOKEN_FIELDS));
  assert.equal(off.headers.get("access-control-allow-origin"), null);
});

test("POST /oauth/register sends open CORS headers on success", async () => {
  const response = await loadRoute("register", true).POST(jsonPost("register", { redirect_uris: [REDIRECT] }));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});
