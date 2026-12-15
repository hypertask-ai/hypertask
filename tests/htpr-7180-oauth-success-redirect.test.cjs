const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const FLAG = "htpr-10312-sign-oauth-success-redirect";
process.env.SESSION_SECRET = "htpr-7180-oauth-success-redirect-test-secret";
let requireSigned = true;
let currentQuery = "";
const sessionCookie = loadModule("src/lib/auth/session.ts").signSession({ id: 42 });
const { default: OAuthSuccessPage } = loadModule("src/app/oauth/success/page.tsx", {
  "next/navigation": { useSearchParams: () => new URLSearchParams(currentQuery), useRouter: () => ({ push() {} }) },
  "next/image": { __esModule: true, default: (props) => React.createElement("img", { alt: props.alt }) },
  "next/headers": { cookies: async () => ({ get: () => ({ value: sessionCookie }) }) },
  "@/lib/flags": stubFlags({ [FLAG]: () => requireSigned }),
});
const getSigner = (() => { let signer; return () => (signer ??= loadModule("src/lib/signedRedirectToken.ts")); })();
const render = async (uri, extra = {}, signed = true) => { requireSigned = signed; currentQuery = new URLSearchParams({ redirect_uri: uri, ...extra }).toString(); return renderToStaticMarkup(await OAuthSuccessPage({ searchParams: Promise.resolve({ redirect_uri: uri, ...extra }) })); };
const refuses = (html) => { assert.doesNotMatch(html, /return to client/i); assert.match(html, /Return to your MCP client to finish setup/); }, allows = (html) => assert.match(html, /Authorize &amp; return to client/);
const UNSAFE = ["javascript:alert(document.cookie)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "http://evil.example/cb", "vbscript:msgbox(1)"], VALID = ["cursor://oauth/callback", "https://claude.ai/api/mcp/callback", "http://localhost:3000/callback", "https://evil.example/cb"];
test("flag on requires a signed redirect_uri bound to the code param", async () => {
  for (const uri of UNSAFE) refuses(await render(uri)); refuses(await render("https://evil.example/cb"));
  const { signSuccessRedirectToken: sign } = getSigner();
  for (const base of VALID) { const uri = `${base}?code=abc`, valid = sign(uri);
    allows(await render(uri, { code: "abc", sig: valid }));
    for (const extra of [{ code: "other", sig: valid }, { code: "abc", sig: valid.slice(0, -1) + (valid.endsWith("A") ? "B" : "A") }, { code: "abc", sig: sign(uri, -1) }, { code: "abc", sig: sign(`${base}?code=other`) }, { code: "abc", sig: sign("https://other.example/cb?code=abc") }, { code: "abc", sig: sign(base) }, {}]) refuses(await render(uri, extra));
  }
});
test("flag off keeps the legacy unsigned redirect behavior", async () => {
  for (const uri of UNSAFE) refuses(await render(uri, {}, false));
  for (const uri of VALID) { allows(await render(`${uri}?code=abc`, { code: "abc" }, false)); assert.match(await render(uri, {}, false), />Return to client</); }
});
