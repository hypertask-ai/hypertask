const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const postcss = require("postcss");
const sass = require("sass");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");

function reducedMotionDeclarations() {
  const css = sass.compile(path.join(root, "src/styles/globals.scss"), {
    loadPaths: [path.join(root, "src/styles"), path.join(root, "node_modules")],
    silenceDeprecations: ["import"],
  }).css;
  const declarations = [];
  postcss.parse(css).walkAtRules("media", (atRule) => {
    if (!/prefers-reduced-motion:\s*reduce/.test(atRule.params)) return;
    atRule.walkRules((rule) => {
      rule.walkDecls((declaration) => {
        declarations.push({
          selector: rule.selector,
          prop: declaration.prop,
          value: declaration.value,
          important: declaration.important === true,
        });
      });
    });
  });
  return declarations;
}

function find(declarations, prop) {
  const found = declarations.find((declaration) => declaration.prop === prop);
  assert.ok(found, `${prop} is missing from the prefers-reduced-motion block`);
  return found;
}

function milliseconds(declaration) {
  const match = /^(-?\d*\.?\d+)ms$/.exec(declaration.value);
  assert.ok(match, `${declaration.prop} must be a millisecond duration, got ${declaration.value}`);
  return Number(match[1]);
}

test("reduced motion collapses every animation, transition and smooth scroll", () => {
  const declarations = reducedMotionDeclarations();
  const selectors = new Set(
    declarations.flatMap((declaration) => declaration.selector.split(",").map((value) => value.trim())),
  );
  assert.deepEqual([...selectors].sort(), ["*", "*::after", "*::before"]);

  const animationDuration = find(declarations, "animation-duration");
  const transitionDuration = find(declarations, "transition-duration");
  assert.ok(milliseconds(animationDuration) <= 0.01, "animation-duration must collapse");
  assert.ok(milliseconds(transitionDuration) <= 0.01, "transition-duration must collapse");
  assert.equal(animationDuration.important, true);
  assert.equal(transitionDuration.important, true);

  assert.equal(find(declarations, "animation-iteration-count").value, "1");
  assert.equal(milliseconds(find(declarations, "animation-delay")), 0);
  assert.equal(milliseconds(find(declarations, "transition-delay")), 0);

  const scrollBehavior = find(declarations, "scroll-behavior");
  assert.equal(scrollBehavior.value, "auto");
  assert.equal(scrollBehavior.important, true);
});

const unusedLayoutImports = [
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

function desktopViewport(phoneZoomEnabled) {
  return loadModule("src/app/layout.tsx", {
    ...Object.fromEntries(unusedLayoutImports.map((name) => [name, {}])),
    "@/utils/serverActions": { isMobileDevice: async () => ({ isMobile: false }) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: "test-session" }) }) },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => ({ id: 985 }) },
    "@/lib/flags": { isFeatureEnabled: async () => phoneZoomEnabled },
    "@/lib/flags/definitions/htpr-8145-phone-zoom": { HTPR_8145_PHONE_ZOOM_FLAG: "htpr-8145-phone-zoom" },
  }).generateViewport();
}

for (const phoneZoomEnabled of [false, true]) {
  test(`desktop viewport zooms past 200 percent, phone zoom flag ${phoneZoomEnabled}`, async () => {
    const viewport = await desktopViewport(phoneZoomEnabled);
    assert.equal(viewport.width, "device-width");
    assert.equal(viewport.initialScale, 1);
    assert.equal(viewport.minimumScale, 0.5);
    assert.equal(viewport.userScalable, true);
    assert.ok(viewport.maximumScale >= 2, `maximumScale ${viewport.maximumScale} caps zoom below 200 percent`);
  });
}

function commandMenuRow(isSelected) {
  const CommandList = loadModule("src/components/Modals/commands/HTC/CommandList.tsx", {
    "@/store": { currentProjectAtom: {} },
    "@/lib/state": { useRecoilState: () => [null, () => {}] },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/components/Common/CommonModalComponents": { ModalRowElementContainer: () => null },
    "@/utils/getCurrentUser": { getCurrentUserFromCookies: () => ({ id: 1 }) },
    "./MobileCommandIcon": { MobileCommandIcon: () => null },
  }).default;
  const command = { key: "create-task", name: "Create task" };
  const noop = () => {};
  const html = renderToStaticMarkup(React.createElement(CommandList, {
    onClickHandler: noop,
    commandLists: [command],
    selectedCommand: isSelected ? command : null,
    handleMouseLeave: noop,
    handleMouseEnter: noop,
    commandRef: { current: null },
    groupIndex: 0,
  }));
  return new JSDOM(html).window.document.querySelector("li");
}

for (const isSelected of [false, true]) {
  test(`command menu row animates colours only, selected ${isSelected}`, () => {
    const row = commandMenuRow(isSelected);
    const classes = row.className.split(/\s+/);
    assert.equal(classes.includes("transition-all"), false);
    assert.equal(classes.includes("transition-colors"), true);
    assert.match(row.textContent, /Create task/);
    assert.equal(classes.includes("bg-active-modal-element"), isSelected);
  });
}
