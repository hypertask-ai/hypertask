const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const flagKey = "htpr-10417-sidebar-onboarding";
const flagModule = { HTPR_10417_SIDEBAR_ONBOARDING_FLAG: flagKey };
const seedTitles = ["Press Ctrl+K: every action is one keystroke away", "Ask the AI to build this board for you", "Hypertask CLI", "Hypertask MCP"];
const seedBoard = { tasks: seedTitles.map((title) => ({ title })) };

test("the flag is a feature that starts at Owner + QA", () => {
  const { default: flag, HTPR_10417_SIDEBAR_ONBOARDING_FLAG: exported } = loadModule("src/lib/flags/definitions/htpr-10417-sidebar-onboarding.ts");
  assert.deepEqual([exported, flag.key, flag.kind, flag.defaultMode, flag.shippedOn, flag.releaseRisk.risk], [flagKey, flagKey, "feature", "OWNER_AND_QA", "2026-12-16", "new"]);
});

test("board progress is false on the untouched seed board and true once the visitor adds cards or sends a starter", () => {
  const { hasGuestBoardProgress } = loadModule("src/lib/demo/guestBoardBuild.ts", { "./isGuestClient": { isGuestCookieUser: () => true } });
  assert.equal(hasGuestBoardProgress(seedBoard), false);
  assert.equal(hasGuestBoardProgress(null), false);
  assert.equal(hasGuestBoardProgress({ tasks: [...seedBoard.tasks, { title: "Ship the pricing page" }] }), true);
  assert.equal(hasGuestBoardProgress({ tasks: [{ title: "Design login" }, { title: "Build API" }, { title: "Write tests" }, { title: "Launch" }] }), true);
  assert.equal(hasGuestBoardProgress(seedBoard, true), true);
});

function loadGuide(project) {
  const { GuestOnboardingSidebarGuide } = loadModule("src/components/AI_CHAT/GuestOnboardingSidebarGuide.tsx", {
    "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/store": { showGuestLoginAtom: "showGuestLogin" },
  });
  const fallback = React.createElement("p", { id: "fallback" }, "Demo chips");
  return renderToStaticMarkup(React.createElement(GuestOnboardingSidebarGuide, { project, onSend: async () => true, fallback }));
}

test("guide shows three labelled choices and the save prompt only after board progress", () => {
  const fresh = loadGuide(seedBoard);
  assert.ok(fresh.includes("Try your board live. What do you want to build?"));
  for (const choice of ["Build a board for my project", "See how coding agents connect", "Just explore the sample board"]) assert.ok(fresh.includes(`aria-label="${choice}"`), choice);
  assert.doesNotMatch(fresh, /Save board free/);
  const progressed = loadGuide({ tasks: [...seedBoard.tasks, { title: "Ship the pricing page" }] });
  assert.ok(progressed.includes("Your board is ready. Save it free to keep every card."));
  assert.ok(progressed.includes('aria-label="Save board free"'));
});

test("the save prompt still shows after choosing to explore the sample board", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const keys = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  const { createRoot } = require("react-dom/client");
  try {
    const { GuestOnboardingSidebarGuide } = loadModule("src/components/AI_CHAT/GuestOnboardingSidebarGuide.tsx", {
      "@/lib/state": { useSetRecoilState: () => () => {} },
      "@/store": { showGuestLoginAtom: "showGuestLogin" },
    });
    const fallback = React.createElement("p", { id: "fallback" }, "Demo chips");
    const render = (project) => React.createElement(GuestOnboardingSidebarGuide, { project, onSend: async () => true, fallback });
    const root = createRoot(dom.window.document.getElementById("root"));
    await React.act(async () => root.render(render(seedBoard)));
    await React.act(async () => dom.window.document.querySelector('[aria-label="Just explore the sample board"]').click());
    assert.ok(dom.window.document.getElementById("fallback"));
    assert.equal(dom.window.document.querySelector('[aria-label="Save board free"]'), null);
    await React.act(async () => root.render(render({ tasks: [...seedBoard.tasks, { title: "Ship the pricing page" }] })));
    assert.ok(dom.window.document.getElementById("fallback"));
    assert.ok(dom.window.document.querySelector('[aria-label="Save board free"]'));
    await React.act(async () => root.unmount());
  } finally {
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
  }
});

function loadWelcome({ flagOn, pathname = "/project", guest = true, boardBuild = false }) {
  const { WelcomeScreen } = loadModule("src/components/AI_CHAT/WelcomeScreen.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && flagOn },
    "@/lib/ai/chipEvents": { signalAiChip: () => {} }, "@/lib/flags/keys": {},
    "@/hooks/General/useHydrated": { useHydrated: () => true },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => ({ isDetailPage: false, handleSendMessage: async () => true }) },
    "next/navigation": { usePathname: () => pathname }, "@tanstack/react-query": { useQuery: () => ({ data: undefined }) },
    "@/lib/state": { useRecoilValue: (atom) => (atom === "project" ? { id: 15, sections: [], tasks: seedBoard.tasks } : null) },
    "@/store": { currentUserAtom: "user", currentProjectAtom: "project" },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => guest }, "@/lib/demo/guestBoardBuild": { isGuestBoardBuild: () => boardBuild },
    "./GuestBoardSpotlight": { GuestBoardSpotlight: () => React.createElement("i", { "data-spotlight": "" }) }, "@/utils/generateTime": { default: () => "now" },
    "./taskSummaryAction": { taskSummaryActionFor: () => null },
    "@/lib/flags/definitions/htpr-10417-sidebar-onboarding": flagModule,
    "./OnboardingSidebarGuide": { OnboardingSidebarGuide: () => null },
    "./GuestOnboardingSidebarGuide": { GuestOnboardingSidebarGuide: ({ project, fallback }) => React.createElement("section", { "data-guest-guide": project.id }, fallback) },
  });
  return WelcomeScreen;
}
const welcomeMarkup = (options) => renderToStaticMarkup(React.createElement(loadWelcome(options)));

test("demo boards hand the welcome to the guest guide when the flag is on and keep today's demo chips when off", () => {
  const off = welcomeMarkup({ flagOn: false });
  assert.doesNotMatch(off, /data-guest-guide/);
  assert.match(off, /What should I work on first\?/);
  const on = welcomeMarkup({ flagOn: true });
  assert.match(on, /data-guest-guide="15"/);
  assert.match(on, /What should I work on first\?/);
  assert.match(welcomeMarkup({ flagOn: true, guest: false, pathname: "/demo/board" }), /data-guest-guide/);
  for (const scope of [{ guest: false }, { pathname: "/chat" }]) assert.doesNotMatch(welcomeMarkup({ flagOn: true, ...scope }), /data-guest-guide/);
});

test("a desktop seed board keeps the board-build chips: under the guide when on, unchanged with the spotlight when off", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const keys = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  const { createRoot } = require("react-dom/client");
  try {
    for (const flagOn of [true, false]) {
      const WelcomeScreen = loadWelcome({ flagOn, boardBuild: true });
      const root = createRoot(dom.window.document.getElementById("root"));
      await React.act(async () => root.render(React.createElement(WelcomeScreen)));
      const html = dom.window.document.body.innerHTML;
      assert.match(html, /Launch a marketing campaign/);
      assert.equal(html.includes("data-guest-guide"), flagOn);
      assert.equal(html.includes("data-spotlight"), !flagOn);
      assert.equal(html.includes("What are you working on?"), true);
      await React.act(async () => root.unmount());
    }
  } finally {
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
  }
});
