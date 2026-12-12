const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

function viewport({ mobile, userId = 985 }) {
  const dependencies = {
    "@/utils/serverActions": { isMobileDevice: async () => ({ isMobile: mobile }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "test-session" }) }) },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => userId === null ? null : { id: userId } },
    "@/lib/flags": { isFeatureEnabled: async (flag) => { assert.equal(typeof flag, "string"); return false; } },
  };
  const unusedImports = [
    "@/styles/globals.scss", "@/styles/tailwindThemes/rounded.css", "@/styles/tailwindThemes/graphite-2.css", "../../tokens.css",
    "@/utils/Providers", "@/hooks/useFlag", "@/components/Analytics/PostHogAnalytics",
    "@vercel/speed-insights/next", "@/components/ErrorBoundary/ClientErrorReporter",
    "@/lib/ai/AiChipEventRecorder", "@/components/System/DeploySkewGuard",
    "@/components/FilesImageFallback", "@/lib/configs/auth.config", "@/lib/configs/general.config",
    "@/lib/fonts/inter", "@/lib/fonts/newsreader", "@/lib/fonts/ibmPlexSans",
    "@/lib/themeVisibilityServer", "@/lib/themePreferences", "@/lib/themeBootScript", "@/lib/appShellBootstrap/client",
    "@/lib/firstScreen/serverBoardDocument", "@/lib/firstScreen/serverInboxDocument",
    "@/lib/firstScreen/serverTicketShell", "@/lib/ticketSidebarBoot",
  ];
  return loadModule("src/app/layout.tsx", {
    ...Object.fromEntries(unusedImports.map(name => [name, {}])),
    ...dependencies,
  }).generateViewport();
}

for (const userId of [985, null]) {
  test(`phone viewport permits fivefold zoom, user ${userId ?? "guest"}`, async () => {
    const result = await viewport({ mobile: true, userId });
    assert.equal(result.maximumScale, 5);
    assert.equal(result.userScalable, true);
    assert.equal(result.initialScale, 1);
    assert.equal(result.minimumScale, 1);
    assert.equal(result.viewportFit, "cover");
    assert.equal(result.interactiveWidget, "resizes-content");
  });
}

test("desktop viewport allows fivefold zoom", async () => {
  const result = await viewport({ mobile: false });
  assert.equal(result.maximumScale, 5);
  assert.equal(result.minimumScale, 0.5);
  assert.equal(result.userScalable, true);
});

for (const file of [
  "src/components/notifications/inboxSplit/SwipeableNotificationRow.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/SwipeableCommentRow.tsx",
]) {
  test(`${path.basename(file)} preserves pan and permits pinch`, () => {
    const Row = loadModule(file, {}).default;
    const html = renderToStaticMarkup(React.createElement(Row, { onArchive() {}, onSnooze() {}, onMore() {} }, "Existing row"));
    const row = new JSDOM(html).window.document.body.firstElementChild;
    assert.equal(row.getAttribute("style").includes("touch-action:pan-y pinch-zoom"), true);
    assert.equal(row.textContent, "Existing row");
  });
}

