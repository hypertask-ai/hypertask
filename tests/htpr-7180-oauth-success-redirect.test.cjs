const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function renderPage(query) {
  const { default: OAuthSuccessPage } = loadModule("src/app/oauth/success/page.tsx", {
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(query),
      useRouter: () => ({ push() {} }),
    },
    "next/image": { __esModule: true, default: (props) => React.createElement("img", { alt: props.alt }) },
  });
  return renderToStaticMarkup(React.createElement(OAuthSuccessPage));
}

for (const uri of ["javascript:alert(document.cookie)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "http://evil.example/cb", "vbscript:msgbox(1)"]) {
  for (const code of ["", "&code=abc"]) {
    test(`success page refuses to return to ${uri}${code ? " with code" : ""}`, () => {
      const html = renderPage(`redirect_uri=${encodeURIComponent(uri)}${code}`);
      assert.doesNotMatch(html, /return to client/i);
      assert.match(html, /Return to your MCP client to finish setup/);
    });
  }
}

for (const uri of ["cursor://oauth/callback", "https://claude.ai/api/mcp/callback", "http://localhost:3000/callback"]) {
  test(`success page still offers return to ${uri}`, () => {
    assert.match(renderPage(`redirect_uri=${encodeURIComponent(uri)}`), />Return to client</);
    assert.match(renderPage(`redirect_uri=${encodeURIComponent(uri)}&code=abc`), /Authorize &amp; return to client/);
  });
}
