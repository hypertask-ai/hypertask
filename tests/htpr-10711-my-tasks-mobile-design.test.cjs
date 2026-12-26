const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const audit = loadModule("e2e/smoke/lib/mobile-design.ts");
const cn = (...parts) => parts.filter(Boolean).join(" ");

const pill = ["top-left", "top-right", "bottom-right", "bottom-left"]
  .map((corner) => `border-${corner}-radius: 9999px;`)
  .join(" ");

function auditPage(markup, sizeOf) {
  const { window } = new JSDOM(
    `<style>.rounded-full { ${pill} background-color: rgb(40, 40, 40); }</style>${markup}`,
    { pretendToBeVisual: true, runScripts: "outside-only" },
  );
  const { document } = window;
  window.matchMedia = () => ({ matches: true });
  Object.defineProperty(window, "innerWidth", { value: 390 });
  Object.defineProperty(window, "innerHeight", { value: 844 });
  window.Element.prototype.getBoundingClientRect = function () {
    const [width, height] = sizeOf(this);
    return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height };
  };
  document.elementFromPoint = () => document.body;
  return {
    evaluate: (fn, arg) => window.eval(`(${fn.toString()})`)(arg),
    waitForTimeout: async () => {},
  };
}

test("the phone Back button is at least 44px tall and the desktop one is unchanged", () => {
  const BackButton = loadModule("src/components/Buttons/BackButton.tsx", {
    "next/navigation": { useRouter: () => ({ back: () => null }) },
    "lucide-react": { ArrowLeft: () => null },
    "../Common/Tooltip": { default: () => null },
    "@/assets/gobackicon.svg": { default: "/goback.svg" },
    "next/image": { default: () => null },
    "@/utils/undoActions/helperFuncs": { cn },
    "@/lib/state": { useRecoilValue: () => true },
    "@/store": { appShellRailAtom: Symbol("appShellRail") },
    "@/lib/constants/appShellRail": { APP_SHELL_RAIL_OFFSET: "56px" },
  }).default;
  const { document } = new JSDOM(renderToStaticMarkup(React.createElement(BackButton))).window;
  const [desktop, phone] = document.querySelectorAll('button[aria-label="Back"]');
  assert.ok(phone.classList.contains("md:hidden"));
  assert.ok(phone.classList.contains("min-h-[44px]"));
  assert.equal(desktop.classList.contains("min-h-[44px]"), false);
});

test("the Switch account avatar passes the mobile radius audit in every theme", async () => {
  const UserAvatar = loadModule("src/components/Common/UserAvatar.tsx", {
    "@/lib/avatar": { getAgentAvatarDataUri: () => null, getAvatarInitials: () => "QA", hasCustomAvatar: () => false },
    "@/utils/undoActions/helperFuncs": { cn },
  }).default;
  const avatar = renderToStaticMarkup(
    React.createElement(UserAvatar, { alt: "Switch account", name: "QA User", size: 28 }),
  );
  const control = '<span class="rounded-full" aria-label="Plain pill">Pill</span>';
  const page = auditPage(`${avatar}${control}`, () => [28, 28]);
  const metrics = await audit.collectMobileMetrics(page);
  for (const theme of audit.MOBILE_THEMES) {
    const { idsByRule } = audit.evaluateMobileDesign("my-tasks", theme, metrics, null, true);
    assert.deepEqual(idsByRule.radius, ["span[aria=Plain pill]"], theme);
  }
});
