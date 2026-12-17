const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("RelativeTime holds its text in the server HTML", () => {
  const RelativeTime = loadModule("src/components/Common/RelativeTime.tsx", {
    "@/utils/generateTime": { default: () => "3 weeks ago" },
  }).default;
  const html = renderToString(React.createElement(RelativeTime, { date: "2026-11-01T00:00:00Z" }));
  assert.equal(html, '<span class="tabular-nums">3 weeks ago</span>');
});

test("verify-email with no token opens on the email card, top-anchored", () => {
  const render = (token) => {
    const Page = loadModule("src/app/verify-email/page.tsx", {
      "next/navigation": { useSearchParams: () => new URLSearchParams(token ? { token } : {}) },
      "@/hooks/useResendVerificationEmail": { useResendVerificationEmail: () => ({ handleResend: () => {} }) },
      "@/hooks/useEmailVerificationStatus": { useEmailVerificationStatus: ({ initialStatus }) => ({ status: initialStatus, errorMessage: "" }) },
      "@/components/EmailVerification/EmailVerificationContent": { EmailVerificationContent: () => "card" },
      "@/components/EmailVerification/VerificationStatusDisplay": { VerificationStatusDisplay: ({ status }) => status },
    }).default;
    return renderToString(React.createElement(Page));
  };
  assert.match(render(null), /card/);
  assert.match(render(null), /items-start justify-center p-4 pt-12 sm:pt-20/);
  assert.match(render("abc"), /verifying/);
});

test("agents keeps the eval panel below the loaded list and reserves the subtitle and skeleton", () => {
  const source = read("src/app/agents/AgentsRegister.tsx");
  assert.doesNotMatch(source, /htpr-9827-page-layout-stability/);
  assert.match(source, /\(agents !== null \|\| Boolean\(error\)\) && \(/);
  assert.match(source, /min-h-\[20px\][^"]*tabular-nums/);
  assert.match(source, /\{\(!error\) && !agents && \(\s*<div role="status">/);
  for (const corner of source.match(/rounded-[\w[\]-]+/g)) assert.match(corner, /^rounded-(none|\[2px\]|\[4px\]|full)$/);
});

test("agents subtitle uses the 13px scale token, not an arbitrary size", () => {
  const source = read("src/app/agents/AgentsRegister.tsx");
  assert.match(source, /mt-1 min-h-\[20px\] text-dense text-text-light-gray tabular-nums/);
  assert.doesNotMatch(source, /mt-1 text-dense text-text-light-gray">/);
});

test("pages header stays on one line", () => {
  const pages = read("src/app/pages/PagesListScreen.tsx");
  assert.match(pages, /flex-nowrap/);
  assert.match(pages, /min-w-\[4ch\][^"]*tabular-nums/);
  assert.match(pages, /shrink-0 whitespace-nowrap/);
});

test("login box keeps its height in both layouts", () => {
  const login = read("src/app/login/LoginComponent.tsx");
  assert.doesNotMatch(login, /useFlag/);
  assert.match(login, /"login-modal flex w-full max-w-\[400px\] flex-col text-center", "min-h-\[531px\]"/);
  assert.match(login, /sm:p-8", "min-h-\[531px\]"/);
  assert.match(login, /"tabular-nums",/);
});
