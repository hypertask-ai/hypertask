const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const FLAG = "htpr-10312-sign-oauth-success-redirect";
process.env.SESSION_SECRET = "htpr-7180-oauth-success-redirect-test-secret";
let requireSigned = true;
const sessionCookie = loadModule("src/lib/auth/session.ts").signSession({ id: 42 });
const { default: OAuthSuccessPage } = loadModule("src/app/oauth/success/page.tsx", {
  "next/navigation": { useRouter: () => ({ push() {} }) },
  "next/image": { __esModule: true, default: (props) => React.createElement("img", { alt: props.alt }) },
  "next/headers": { cookies: async () => ({ get: () => ({ value: sessionCookie }) }) },
  "@/lib/flags": stubFlags({ [FLAG]: () => requireSigned }),
});
const { signSuccessRedirectToken } = loadModule("src/lib/signedRedirectToken.ts");
const render = async (uri, extra = {}, signed = requireSigned) => { requireSigned = signed; return renderToStaticMarkup(await OAuthSuccessPage({ searchParams: Promise.resolve({ redirect_uri: uri, ...extra }) })); };
const refuses = (html) => { assert.doesNotMatch(html, /return to client/i); assert.match(html, /Return to your MCP client to finish setup/); };
const UNSAFE = ["javascript:alert(document.cookie)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "http://evil.example/cb", "vbscript:msgbox(1)"];
const VALID = ["cursor://oauth/callback", "https://claude.ai/api/mcp/callback", "http://localhost:3000/callback", "https://evil.example/cb"];
for (const signed of [true, false]) test(`success page flag ${signed ? "on" : "off"} enforces redirect rules`, async () => {
  for (const uri of UNSAFE) refuses(await render(uri, {}, signed));
  for (const uri of VALID) {
    const signedHtml = await render(uri, { code: "abc", sig: signSuccessRedirectToken(uri, "abc") }, signed);
    assert.match(signedHtml, /Authorize &amp; return to client/);
    if (!signed) {
      assert.match(await render(uri, {}, false), />Return to client</);
      assert.match(await render(uri, { code: "abc" }, false), /Authorize &amp; return to client/);
      continue;
    }
    for (const extra of [{}, { code: "abc" }]) refuses(await render(uri, extra, true));
    const valid = signSuccessRedirectToken(uri, "abc");
    const tampered = `${valid.slice(0, -1)}${valid.endsWith("A") ? "B" : "A"}`;
    for (const extra of [{ code: "abc", sig: tampered }, { code: "abc", sig: signSuccessRedirectToken(uri, null) }, { code: "abc", sig: signSuccessRedirectToken(uri, "abc", -1) }, { sig: signSuccessRedirectToken("https://other.example/cb", null) }]) refuses(await render(uri, extra, true));
  }
});
