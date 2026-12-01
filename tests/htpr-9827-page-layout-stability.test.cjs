const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9827-page-layout-stability";
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flagStub = (on) => ({ useFlag: (key) => key === FLAG && on });

test("flag is an OWNER_AND_QA improvement", () => {
  const source = read(`src/lib/flags/definitions/${FLAG}.ts`);
  assert.match(source, new RegExp(`"${FLAG}"`));
  assert.match(source, /kind: "improvement"/);
  assert.match(source, /defaultMode: "OWNER_AND_QA"/);
});

test("RelativeTime holds its text in the server HTML only with the flag on", () => {
  const render = (on) => {
    const RelativeTime = loadModule("src/components/Common/RelativeTime.tsx", {
      "@/hooks/useFlag": flagStub(on),
      "@/utils/generateTime": { default: () => "3 weeks ago" },
    }).default;
    return renderToString(React.createElement(RelativeTime, { date: "2026-11-01T00:00:00Z" }));
  };
  assert.equal(render(false), "");
  assert.equal(render(true), '<span class="tabular-nums">3 weeks ago</span>');
});

test("verify-email with no token opens on the email card, top-anchored, only with the flag on", () => {
  const render = (on, token) => {
    const Page = loadModule("src/app/verify-email/page.tsx", {
      "@/hooks/useFlag": flagStub(on),
      "next/navigation": { useSearchParams: () => new URLSearchParams(token ? { token } : {}) },
      "@/hooks/useResendVerificationEmail": { useResendVerificationEmail: () => ({ handleResend: () => {} }) },
      "@/hooks/useEmailVerificationStatus": { useEmailVerificationStatus: ({ initialStatus }) => ({ status: initialStatus, errorMessage: "" }) },
      "@/components/EmailVerification/EmailVerificationContent": { EmailVerificationContent: () => "card" },
      "@/components/EmailVerification/VerificationStatusDisplay": { VerificationStatusDisplay: ({ status }) => status },
    }).default;
    return renderToString(React.createElement(Page));
  };
  assert.match(render(false, null), /verifying/);
  assert.match(render(false, null), /items-center justify-center p-4"/);
  assert.match(render(true, null), /card/);
  assert.match(render(true, null), /items-start justify-center p-4 pt-12 sm:pt-20/);
  assert.match(render(true, "abc"), /verifying/);
});

test("agents keeps the eval panel below the loaded list and reserves the subtitle and skeleton", () => {
  const source = read("src/app/agents/AgentsRegister.tsx");
  assert.match(source, /useFlag\("htpr-9827-page-layout-stability"\)/);
  assert.match(source, /stableLayout \? \(\s*\(agents !== null \|\| Boolean\(error\)\) && \(/);
  assert.match(source, /min-h-\[20px\][^"]*tabular-nums/);
  assert.match(source, /stableLayout && !error && !agents && \(\s*<div role="status">/);
  for (const corner of source.match(/rounded-[\w[\]-]+/g)) assert.match(corner, /^rounded-(none|\[2px\]|\[4px\]|full)$/);
});

test("agents subtitle uses the 13px scale token, not an arbitrary size", () => {
  const source = read("src/app/agents/AgentsRegister.tsx");
  assert.match(source, /mt-1 min-h-\[20px\] text-dense text-text-light-gray tabular-nums/);
  assert.match(source, /mt-1 text-dense text-text-light-gray">\{subtitle\}/);
});

test("pages header stays on one line with the flag on", () => {
  const pages = read("src/app/pages/PagesListScreen.tsx");
  assert.match(pages, /stableLayout \? "flex-nowrap" : "flex-wrap"/);
  assert.match(pages, /min-w-\[4ch\][^"]*tabular-nums/);
  assert.match(pages, /stableLayout \? " shrink-0 whitespace-nowrap" : ""/);
});

test("login box keeps its height in both layouts with the flag on", () => {
  const login = read("src/app/login/LoginComponent.tsx");
  assert.match(login, /const layoutStable = useFlag\(HTPR_9827_PAGE_LAYOUT_STABILITY_FLAG\);/);
  assert.doesNotMatch(login, /layoutStable\?: boolean/);
  assert.match(login, /"login-modal flex w-full max-w-\[400px\] flex-col text-center", layoutStable && "min-h-\[531px\]"/);
  assert.match(login, /sm:p-8", layoutStable && "min-h-\[531px\]"/);
  assert.match(login, /layoutStable && "tabular-nums"/);
});
