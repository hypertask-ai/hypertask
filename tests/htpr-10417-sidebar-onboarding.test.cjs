const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const flagKey = "htpr-10417-sidebar-onboarding";
const flagModule = { HTPR_10417_SIDEBAR_ONBOARDING_FLAG: flagKey };

test("the flag is a feature that starts at Owner + QA", () => {
  const { default: flag, HTPR_10417_SIDEBAR_ONBOARDING_FLAG: exported } = loadModule("src/lib/flags/definitions/htpr-10417-sidebar-onboarding.ts");
  assert.equal(exported, flagKey);
  assert.equal(flag.key, flagKey);
  assert.equal(flag.kind, "feature");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.shippedOn, "2026-12-16");
  assert.equal(flag.releaseRisk.risk, "new");
  assert.ok(flag.description.length > 20);
  assert.ok(flag.releaseRisk.reason.length > 20);
});

test("the sidebar opens itself only for signed-in members on a desktop board", () => {
  const { sidebarOnboardingAutoOpenAllowed } = loadModule("src/lib/aiChat/guestAutoOpen.ts");
  const board = { user: { id: 985, uid: "member-uid" }, page: "aiChatOpenBoards", mobile: false };
  assert.equal(sidebarOnboardingAutoOpenAllowed(board), true);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, mobile: true }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, user: { id: 986, uid: "guest_abc" } }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, user: null }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, user: { uid: "member-uid" } }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, page: "aiChatOpenTickets" }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, page: "aiChatOpenNewTickets" }), false);
  assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, page: null }), false);
});

function welcomeMarkup({ flagOn, pathname = "/project", guest = false }) {
  const { WelcomeScreen } = loadModule("src/components/AI_CHAT/WelcomeScreen.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && flagOn },
    "@/lib/ai/chipEvents": { signalAiChip: () => {} },
    "@/lib/flags/keys": {},
    "@/hooks/General/useHydrated": { useHydrated: () => false },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => ({ isDetailPage: false, handleSendMessage: async () => true }) },
    "next/navigation": { usePathname: () => pathname },
    "@tanstack/react-query": { useQuery: () => ({ data: undefined }) },
    "@/lib/state": { useRecoilValue: (atom) => (atom === "user" ? { id: 985 } : atom === "project" ? { id: 15, sections: [] } : null) },
    "@/store": { currentUserAtom: "user", currentProjectAtom: "project" },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => guest },
    "@/lib/demo/guestBoardBuild": { isGuestBoardBuild: () => false },
    "./GuestBoardSpotlight": { GuestBoardSpotlight: () => null },
    "@/utils/generateTime": { default: () => "now" },
    "./taskSummaryAction": { taskSummaryActionFor: () => null },
    "@/lib/flags/definitions/htpr-10417-sidebar-onboarding": flagModule,
    "./OnboardingSidebarGuide": {
      OnboardingSidebarGuide: ({ projectId, userId, fallback }) =>
        React.createElement("section", { "data-guide": `${userId}:${projectId}` }, fallback),
    },
  });
  return renderToStaticMarkup(React.createElement(WelcomeScreen));
}

test("flag off keeps the board welcome exactly as today", () => {
  const off = welcomeMarkup({ flagOn: false });
  assert.doesNotMatch(off, /data-guide/);
  assert.match(off, /What should I work on next\?/);
});

test("flag on hands the board welcome to the guide, with today's suggestions as its fallback", () => {
  const on = welcomeMarkup({ flagOn: true });
  assert.match(on, /data-guide="985:15"/);
  assert.match(on, /What should I work on next\?/);
  assert.doesNotMatch(welcomeMarkup({ flagOn: true, pathname: "/chat" }), /data-guide/);
  assert.doesNotMatch(welcomeMarkup({ flagOn: true, pathname: "/demo/board" }), /data-guide/);
  assert.doesNotMatch(welcomeMarkup({ flagOn: true, guest: true }), /data-guide/);
});

function loadGuide({ flagOn = true, open = true, blocked = open, cachedEligible = false, close = async () => {} } = {}) {
  const overlayCalls = [];
  const { OnboardingSidebarGuide } = loadModule("src/components/AI_CHAT/OnboardingSidebarGuide.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && flagOn },
    "@/lib/flags/definitions/htpr-10417-sidebar-onboarding": flagModule,
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: () => (cachedEligible ? { eligible: true } : undefined) }) },
    "@/hooks/useConnectAgentOverlay": {
      useConnectAgentOverlay: (...args) => { overlayCalls.push(args); return { open, blocked, close }; },
    },
    "@/components/PageComponents/Onboarding/Screens/ConnectAIOnboardingScreen": {
      ConnectAIOnboardingScreen: () => React.createElement("div", { id: "connect-screen" }),
    },
  });
  return { OnboardingSidebarGuide, overlayCalls };
}

const fallback = React.createElement("p", { id: "fallback" }, "Today's suggestions");
const guideProps = { projectId: 15, userId: 985, onSend: async () => true, fallback };

test("the guide shows three choices while the first-board check is open", () => {
  const { OnboardingSidebarGuide, overlayCalls } = loadGuide();
  const markup = renderToStaticMarkup(React.createElement(OnboardingSidebarGuide, guideProps));
  assert.deepEqual(overlayCalls[0], [15, 985, true]);
  assert.match(markup, /Your board is live\. How do you want to start\?/);
  assert.match(markup, /Connect my coding agent/);
  assert.match(markup, /Build a board for my project/);
  assert.match(markup, /Just let me look around/);
  assert.doesNotMatch(markup, /id="fallback"/);
  assert.doesNotMatch(markup, /rounded-full|rounded-lg|rounded-xl|<select|type="checkbox"|type="radio"/);
});

test("the guide falls back to today's welcome when the check is closed or the flag is off", () => {
  const closed = loadGuide({ open: false, blocked: false });
  assert.match(renderToStaticMarkup(React.createElement(closed.OnboardingSidebarGuide, guideProps)), /id="fallback"/);
  const off = loadGuide({ flagOn: false });
  assert.match(renderToStaticMarkup(React.createElement(off.OnboardingSidebarGuide, guideProps)), /id="fallback"/);
  assert.deepEqual(off.overlayCalls[0], [15, 985, false]);
});

test("a cached open check keeps the guide on screen during its refetch instead of flashing the fallback", () => {
  const refetching = loadGuide({ open: false, blocked: true, cachedEligible: true });
  assert.match(renderToStaticMarkup(React.createElement(refetching.OnboardingSidebarGuide, guideProps)), /Your board is live/);
  const firstFetch = loadGuide({ open: false, blocked: true, cachedEligible: false });
  assert.match(renderToStaticMarkup(React.createElement(firstFetch.OnboardingSidebarGuide, guideProps)), /id="fallback"/);
});

async function withGuideDom(options, run) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=15" });
  const keys = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT", "fetch"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const requests = [];
  const values = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true, fetch: async (url, init) => { requests.push([url, init?.method]); return { ok: true }; } };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  const { createRoot } = require("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root"));
  const click = async (text) => {
    const button = [...dom.window.document.querySelectorAll("button")].find((item) => item.textContent.includes(text));
    assert.ok(button, `button ${text}`);
    await React.act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    const { OnboardingSidebarGuide } = loadGuide(options.guide);
    await React.act(async () => { root.render(React.createElement(OnboardingSidebarGuide, { ...guideProps, ...options.props })); });
    await run({ document: dom.window.document, click, requests });
  } finally {
    await React.act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  }
}

test("Just let me look around records the dismissal and closes the guide", async () => {
  let closed = 0;
  await withGuideDom({ guide: { close: async () => { closed += 1; } } }, async ({ click, requests }) => {
    await click("Just let me look around");
    assert.deepEqual(requests, [["/api/users/ai-connection-status?mode=overlay", "POST"]]);
    assert.equal(closed, 1);
  });
});

test("Build a board offers three starters that send a prompt and then dismiss", async () => {
  const sent = [];
  let closed = 0;
  await withGuideDom({
    guide: { close: async () => { closed += 1; } },
    props: { onSend: async (prompt) => { sent.push(prompt); return true; } },
  }, async ({ document, click, requests }) => {
    await click("Build a board for my project");
    assert.match(document.body.textContent, /What are you working on\? Pick one or type below\./);
    for (const label of ["Build a SaaS MVP", "Manage a client CRO roadmap", "Run an engineering sprint"]) assert.match(document.body.textContent, new RegExp(label));
    await click("Run an engineering sprint");
    assert.deepEqual(sent, ["Fill this board with real tasks to run an engineering sprint."]);
    assert.deepEqual(requests, [["/api/users/ai-connection-status?mode=overlay", "POST"]]);
    assert.equal(closed, 1);
    await click("Back to choices");
    assert.match(document.body.textContent, /Your board is live/);
  });
});

test("Connect my coding agent shows the shared connect screen with a way back", async () => {
  await withGuideDom({}, async ({ document, click }) => {
    await click("Connect my coding agent");
    assert.ok(document.getElementById("connect-screen"));
    await click("Back to choices");
    assert.match(document.body.textContent, /Connect my coding agent/);
  });
});
