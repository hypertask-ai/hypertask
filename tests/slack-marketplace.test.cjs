const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { renderToStaticMarkup } = require("react-dom/server");
const { root, loadTs } = require("./slack-app-fixtures.cjs");


function loadPage(relativePath, user) {
  const javascript = ts.transpileModule(fs.readFileSync(path.join(root, relativePath), "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: relativePath,
  }).outputText;
  const mocks = {
    "next/navigation": { notFound: () => { throw new Error("NOT_FOUND"); } },
    "next/headers": { headers: async () => new Headers() },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => user },
    "@/lib/auth/requestBaseUrl": { getRequestBaseUrl: () => "https://app.hypertask.ai" },
    "@/lib/slack/authorize": {
      SLACK_BOT_SCOPES: ["commands"],
      buildSlackAuthorizeUrl: () => new URL("https://slack.com/oauth/v2/authorize"),
    },
  };
  const mod = { exports: {} };
  new Function("module", "exports", "require", javascript)(mod, mod.exports, (request) => {
    if (Object.hasOwn(mocks, request)) return mocks[request];
    assert.ok(["react/jsx-runtime", "next/link"].includes(request), `Unexpected dependency: ${request}`);
    return require(request);
  });
  return mod.exports.default;
}

const supportPath = "src/app/slack/support/page.tsx";
const installPath = "src/app/add-to-slack/page.tsx";

test("support renders anonymously and includes setup, retention, uninstall, and existing support email", async () => {
  const html = renderToStaticMarkup(await loadPage(supportPath, null)());
  for (const copy of ["/ht connect", "/ht disconnect", "automatically", "8,000 bytes", "24 hours", "no expiry", "not immediately purged", "organization-wide installs are not supported", "mailto:help@hypertask.ai"]) {
    assert.ok(html.includes(copy), copy);
  }
  const existingSupport = fs.readFileSync(path.join(root, "src/components/Modals/Settings/SettingsShell.tsx"), "utf8");
  assert.ok(existingSupport.includes("mailto:help@hypertask.ai"));
});

test("Add to Slack renders for every visitor with the Marketplace links", async () => {
  for (const user of [null, { id: 985 }]) {
    const html = renderToStaticMarkup(await loadPage(installPath, user)());
    assert.match(html, /Support the \/ht slash command/);
    assert.ok(html.includes("Add to Slack"));
    for (const href of ["https://hypertask.ai/privacy/", "https://hypertask.ai/terms/", "/slack/support"]) {
      assert.equal(html.includes(`href="${href}"`), true, href);
    }
    assert.doesNotMatch(html, /\/hypertask\b(?!\.)/);
  }
});

test("support is exempt from signed-out and incomplete-onboarding redirects, without exposing sibling routes", () => {
  const proxy = fs.readFileSync(path.join(root, "src/proxy.ts"), "utf8");
  const publicRoutes = proxy.slice(proxy.indexOf("if (currentPath.startsWith(\"/invite\""), proxy.indexOf("if (currentPath === \"/\") {\n      return"));
  const onboarding = proxy.slice(proxy.indexOf("!checkIfOnboarded(user)"), proxy.indexOf("if (currentPath === trial"));
  assert.match(publicRoutes, /currentPath === '\/slack\/support'/);
  assert.match(onboarding, /currentPath !== '\/slack\/support'/);
  assert.equal(publicRoutes.includes("currentPath.startsWith('/slack')"), false);
});

test("submission keeps organization deployment off and documents the support URL and real storage", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "docs/slack-app-manifest.json"), "utf8"));
  assert.equal(manifest.settings.org_deploy_enabled, false);
  const doc = fs.readFileSync(path.join(root, "docs/slack-marketplace-submission.md"), "utf8");
  for (const copy of ["https://app.hypertask.ai/slack/support", "team.id", "8,000 bytes", "24-hour TTL", "automatically link", "not purged immediately", "htpr-6921-slack-marketplace"]) {
    assert.ok(doc.includes(copy), copy);
  }
  for (const relativePath of [supportPath, installPath, "docs/slack-marketplace-submission.md"]) {
    const source = fs.readFileSync(path.join(root, relativePath), "utf8");
    assert.equal(source.includes("\u2014"), false, relativePath);
    assert.doesNotMatch(source, /\/hypertask\b(?!\.)/, relativePath);
  }
});
