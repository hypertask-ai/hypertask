const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const flagKey = "htpr-10417-sidebar-onboarding";
const flagModule = { HTPR_10417_SIDEBAR_ONBOARDING_FLAG: flagKey };
test("the flag is a feature that starts at Owner + QA", () => {
  const { default: flag, HTPR_10417_SIDEBAR_ONBOARDING_FLAG: exported } = loadModule("src/lib/flags/definitions/htpr-10417-sidebar-onboarding.ts");
  assert.deepEqual([exported, flag.key, flag.kind, flag.defaultMode, flag.releaseRisk.risk], [flagKey, flagKey, "feature", "OWNER_AND_QA", "new"]);
});
test("the sidebar opens itself only for signed-in members on a desktop board", () => {
  const { sidebarOnboardingAutoOpenAllowed } = loadModule("src/lib/aiChat/guestAutoOpen.ts");
  const board = { user: { id: 985, uid: "member-uid" }, page: "aiChatOpenBoards", mobile: false };
  assert.equal(sidebarOnboardingAutoOpenAllowed(board), true);
  for (const patch of [{ mobile: true }, { user: { id: 986, uid: "guest_abc" } }, { user: null }, { user: { uid: "member-uid" } }, { page: "aiChatOpenTickets" }, { page: null }])
    assert.equal(sidebarOnboardingAutoOpenAllowed({ ...board, ...patch }), false);
});
test("welcome landing marks and clears a board", () => {
  const store = loadModule("src/lib/aiChat/guestAutoOpen.ts");
  assert.equal(store.hasSidebarOnboardingWelcome(15), false);
  store.markSidebarOnboardingWelcome(15);
  assert.equal(store.hasSidebarOnboardingWelcome(15), true);
  store.clearSidebarOnboardingWelcome(15);
  assert.equal(store.hasSidebarOnboardingWelcome(15), false);
});
function welcomeMarkup({ flagOn, pathname = "/project", guest = false }) {
  const { WelcomeScreen } = loadModule("src/components/AI_CHAT/WelcomeScreen.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && flagOn },
    "@/lib/ai/chipEvents": { signalAiChip: () => {} }, "@/lib/flags/keys": {},
    "@/hooks/General/useHydrated": { useHydrated: () => false },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => ({ isDetailPage: false, handleSendMessage: async () => true }) },
    "next/navigation": { usePathname: () => pathname }, "@tanstack/react-query": { useQuery: () => ({ data: undefined }) },
    "@/lib/state": { useRecoilValue: (atom) => (atom === "user" ? { id: 985 } : atom === "project" ? { id: 15, sections: [] } : null) },
    "@/store": { currentUserAtom: "user", currentProjectAtom: "project" },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => guest }, "@/lib/demo/guestBoardBuild": { isGuestBoardBuild: () => false },
    "./GuestBoardSpotlight": { GuestBoardSpotlight: () => null }, "@/utils/generateTime": { default: () => "now" },
    "./taskSummaryAction": { taskSummaryActionFor: () => null },
    "@/lib/flags/definitions/htpr-10417-sidebar-onboarding": flagModule,
    "./OnboardingSidebarGuide": { OnboardingSidebarGuide: ({ projectId, userId, fallback }) => React.createElement("section", { "data-guide": `${userId}:${projectId}` }, fallback) },
  });
  return renderToStaticMarkup(React.createElement(WelcomeScreen));
}
test("flag off keeps today's welcome and flag on hands it to the guide", () => {
  const off = welcomeMarkup({ flagOn: false });
  assert.doesNotMatch(off, /data-guide/);
  assert.match(off, /What should I work on next\?/);
  const on = welcomeMarkup({ flagOn: true });
  assert.match(on, /data-guide="985:15"/);
  assert.match(on, /What should I work on next\?/);
  for (const scope of [{ pathname: "/chat" }, { pathname: "/demo/board" }, { guest: true }]) assert.doesNotMatch(welcomeMarkup({ flagOn: true, ...scope }), /data-guide/);
});
function loadGuide({ flagOn = true, open = true, blocked = open, cachedEligible = false, close = async () => {}, store } = {}) {
  const overlayCalls = [];
  const { OnboardingSidebarGuide } = loadModule("src/components/AI_CHAT/OnboardingSidebarGuide.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && flagOn },
    "@/lib/flags/definitions/htpr-10417-sidebar-onboarding": flagModule,
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: () => (cachedEligible ? { eligible: true } : undefined) }) },
    "@/hooks/useConnectAgentOverlay": { useConnectAgentOverlay: (...args) => { overlayCalls.push(args); return { open, blocked, close }; } },
    "@/components/PageComponents/Onboarding/Screens/ConnectAIOnboardingScreen": { ConnectAIOnboardingScreen: () => React.createElement("div", { id: "connect-screen" }) },
    ...(store ? { "@/lib/aiChat/guestAutoOpen": store } : {}),
  });
  return { OnboardingSidebarGuide, overlayCalls };
}
const fallback = React.createElement("p", { id: "fallback" }, "Today's suggestions");
const guideProps = { projectId: 15, userId: 985, onSend: async () => true, fallback };
const guideMarkup = (guide) => renderToStaticMarkup(React.createElement(guide.OnboardingSidebarGuide, guideProps));
test("guide shows three choices, falls back when closed or off, and holds cached state while refetching", () => {
  const guide = loadGuide();
  const markup = guideMarkup(guide);
  assert.deepEqual(guide.overlayCalls[0], [15, 985, true]);
  for (const choice of ["Your board is live. How do you want to start?", "Connect my coding agent", "Build a board for my project", "Just let me look around"]) assert.ok(markup.includes(choice), choice);
  assert.doesNotMatch(markup, /id="fallback"/);
  const closed = loadGuide({ open: false, blocked: false });
  assert.match(guideMarkup(closed), /id="fallback"/);
  const off = loadGuide({ flagOn: false });
  assert.match(guideMarkup(off), /id="fallback"/);
  assert.deepEqual(off.overlayCalls[0], [15, 985, false]);
  assert.ok(guideMarkup(loadGuide({ open: false, blocked: true, cachedEligible: true })).includes("Your board is live"));
  assert.match(guideMarkup(loadGuide({ open: false, blocked: true, cachedEligible: false })), /id="fallback"/);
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
    await React.act(async () => { button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  try {
    const { OnboardingSidebarGuide } = loadGuide(options.guide);
    await React.act(async () => { root.render(React.createElement(OnboardingSidebarGuide, { ...guideProps, ...options.props })); });
    await run({ document: dom.window.document, click, requests });
  } finally {
    await React.act(async () => root.unmount());
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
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
  await withGuideDom({ guide: { close: async () => { closed += 1; } }, props: { onSend: async (prompt) => { sent.push(prompt); return true; } } }, async ({ document, click, requests }) => {
    await click("Build a board for my project");
    assert.ok(document.body.textContent.includes("What are you working on? Pick one or type below."));
    for (const label of ["Build a SaaS MVP", "Manage a client CRO roadmap", "Run an engineering sprint"]) assert.ok(document.body.textContent.includes(label));
    await click("Run an engineering sprint");
    assert.deepEqual(sent, ["Fill this board with real tasks to run an engineering sprint."]);
    assert.deepEqual(requests, [["/api/users/ai-connection-status?mode=overlay", "POST"]]);
    assert.equal(closed, 1);
    await click("Back to choices");
    assert.ok(document.body.textContent.includes("Your board is live"));
  });
});
test("Connect my coding agent shows the shared connect screen with a way back", async () => {
  await withGuideDom({}, async ({ document, click }) => {
    await click("Connect my coding agent");
    assert.ok(document.getElementById("connect-screen"));
    await click("Back to choices");
    assert.ok(document.body.textContent.includes("Connect my coding agent"));
  });
});
test("a welcome recorded before the flag turns on still shows the guide once the flag is on", async () => {
  const store = loadModule("src/lib/aiChat/guestAutoOpen.ts");
  store.markSidebarOnboardingWelcome(15);
  await withGuideDom({ guide: { flagOn: false, open: false, blocked: false, store } }, async ({ document }) => {
    assert.ok(document.body.textContent.includes("Today's suggestions"));
    assert.ok(!document.body.textContent.includes("Your board is live"));
  });
  await withGuideDom({ guide: { flagOn: true, open: false, blocked: false, store } }, async ({ document }) => {
    assert.ok(document.body.textContent.includes("Your board is live"));
  });
});
async function withAutoOpen(run) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=15" });
  const keys = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const values = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  const { createRoot } = require("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root"));
  const store = loadModule("src/lib/aiChat/guestAutoOpen.ts");
  const navigation = loadModule("src/lib/aiChat/chatNavigationState.ts", {});
  const atoms = Object.fromEntries(["currentUserAtom", "currentProjectAtom", "aiChatAutoOpenPageAtom", "aiChatNewTicketPathAtom", "aiChatAutoOpenSuppressedAtom", "aiChatPinnedAtom", "showAIChatInterfaceAtom", "aiChatExplicitOpenAtAtom", "aiChatEmbeddedTicketPathAtom"].map((name) => [name, name]));
  const stateValues = new Map([
    [atoms.currentUserAtom, { id: 985, uid: "member-uid" }],
    [atoms.currentProjectAtom, { id: 15 }],
    [atoms.aiChatAutoOpenPageAtom, null],
    [atoms.aiChatNewTicketPathAtom, null],
    [atoms.aiChatAutoOpenSuppressedAtom, false],
    [atoms.aiChatPinnedAtom, false],
    [atoms.showAIChatInterfaceAtom, false],
    [atoms.aiChatExplicitOpenAtAtom, null],
    [atoms.aiChatEmbeddedTicketPathAtom, null],
  ]);
  const listeners = new Set();
  const write = (atom, next) => {
    const value = typeof next === "function" ? next(stateValues.get(atom) ?? null) : next;
    if (Object.is(value, stateValues.get(atom))) return;
    stateValues.set(atom, value);
    listeners.forEach((listener) => listener());
  };
  const setters = new Map();
  const setter = (atom) => {
    if (!setters.has(atom)) setters.set(atom, (next) => write(atom, next));
    return setters.get(atom);
  };
  const state = {
    useRecoilValue: (atom) => React.useSyncExternalStore(
      (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      () => stateValues.get(atom) ?? null,
    ),
    useRecoilState: (atom) => [state.useRecoilValue(atom), setter(atom)],
    useSetRecoilState: setter,
  };
  let pathname = "/project";
  let search = new URLSearchParams();
  let version = 0;
  const { loader } = require("./helpers/htpr-7260-ui.cjs");
  const load = loader({
    "@/store": atoms,
    "@/lib/state": state,
    "@/hooks/useFlag": { useFlag: () => false },
    "next/navigation": { usePathname: () => pathname, useSearchParams: () => search },
    "@/lib/aiChat/chatNavigationState": navigation,
    "@/lib/aiChat/guestAutoOpen": store,
    "@/hooks/useConnectAgentOverlay": { useConnectAgentOverlay: () => ({ open: false, blocked: false, close: async () => {} }) },
    "./useAiChatOpenPreferences": { useSyncAiChatOpenPreferences() {}, useAiChatOpenPreferences: () => ({ enabled: true, ready: true, flagReady: true, values: { aiChatOpenBoards: true, aiChatOpenTickets: true, aiChatOpenNewTickets: true } }) },
    "./useKeepChatClosed": { useKeepChatClosed: () => ({ keepChatClosed: false, ready: true }) },
  });
  const { useAiChatAutoOpen } = load("src/hooks/General/useAiChatAutoOpen.ts");
  function Probe() {
    useAiChatAutoOpen(false);
    return null;
  }
  const flush = async () => { await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const renderAt = async (nextPathname, query) => {
    pathname = nextPathname;
    search = new URLSearchParams(query);
    version += 1;
    await React.act(async () => root.render(React.createElement(Probe, { version })));
    await flush();
  };
  const set = async (atom, value) => {
    await React.act(async () => write(atom, value));
    await flush();
  };
  try {
    await run({ renderAt, set, store, navigation, atoms, stateValues });
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
  }
}
test("welcome handoff marks the board, skips the saved closed sidebar once, then persists later toggles with the flag off", async () => {
  await withAutoOpen(async ({ renderAt, set, store, navigation, atoms, stateValues }) => {
    store.clearSidebarOnboardingWelcome(15);
    const key = navigation.chatNavigationKey(985, 15);
    navigation.writeChatNavigationState(key, { open: false });
    await renderAt("/project", "welcome_ai=1&id=15");
    assert.equal(store.hasSidebarOnboardingWelcome(15), true);
    await set(atoms.showAIChatInterfaceAtom, true);
    await renderAt("/project", "id=15");
    assert.equal(stateValues.get(atoms.showAIChatInterfaceAtom), true);
    assert.equal(navigation.readChatNavigationState(key).open, true);
    await renderAt("/settings/profile", "id=15");
    await set(atoms.showAIChatInterfaceAtom, false);
    await renderAt("/project", "id=15");
    assert.equal(stateValues.get(atoms.showAIChatInterfaceAtom), true);
    await set(atoms.showAIChatInterfaceAtom, false);
    assert.equal(navigation.readChatNavigationState(key).open, false);
  });
});
test("welcome landing records the board before the URL cleanup and keeps the sidebar open", () => {
  const landing = read("src/app/[...boardURL]/LandingPage.tsx");
  assert.match(landing, /import \{ markSidebarOnboardingWelcome \} from "@\/lib\/aiChat\/guestAutoOpen";/);
  const block = landing.slice(landing.indexOf('if (params.get("welcome_ai") === "1"'));
  const markPos = block.indexOf("markSidebarOnboardingWelcome(currentProject.id as ProjectId)");
  assert.ok(markPos >= 0);
  assert.ok(markPos < block.indexOf('params.delete("welcome_ai")'));
  const immediateStart = landing.indexOf('if (searchParams?.get("welcome_ai") !== "1"');
  const repairStart = landing.indexOf("if (!searchParams || !slugs || surfaceInitializedFor !== surfaceInitializationKey) return;");
  assert.ok(immediateStart >= 0);
  assert.ok(repairStart > immediateStart);
  const immediate = landing.slice(immediateStart, repairStart);
  assert.match(immediate, /const projectId = Number\(searchParams\.get\("id"\) \|\| slugs \|\| 0\);/);
  assert.match(immediate, /markSidebarOnboardingWelcome\(projectId as ProjectId\);/);
  assert.match(immediate, /setShowAiChatInterface\(true\);/);
  const repair = landing.slice(repairStart);
  assert.ok(repair.indexOf('if (!currentProject || (!viewMetadataReady && (dataFetching || waitingForBoardHydration))) return;') < repair.indexOf('if (params.get("welcome_ai") === "1")'));
  const repairWelcome = repair.slice(repair.indexOf('if (params.get("welcome_ai") === "1"'), repair.indexOf('params.delete("welcome_ai")'));
  assert.ok(repairWelcome.indexOf("markSidebarOnboardingWelcome(currentProject.id as ProjectId)") >= 0);
  const hook = read("src/hooks/General/useAiChatAutoOpen.ts");
  assert.match(hook, /import \{[^}]*hasSidebarOnboardingWelcome[^}]*markSidebarOnboardingWelcome[^}]*\} from "@\/lib\/aiChat\/guestAutoOpen";/);
  assert.match(hook, /const isWelcomeQuery = search\?\.get\("welcome_ai"\) === "1";/);
  assert.match(hook, /const welcomeBoardId = Number\(search\?\.get\("id"\) \|\| board\?\.id \|\| 0\) as ProjectId;/);
  assert.match(hook, /if \(typeof window !== "undefined" && isWelcomeQuery\)\s*\n\s*markSidebarOnboardingWelcome\(welcomeBoardId\);/);
  assert.doesNotMatch(hook, /sidebarOnboardingEnabled && (?:isWelcomeQuery|search\?\.get\("welcome_ai"\))/);
  const manualOpen = hook.split("\n").find((line) => line.includes("const manualOpen ="));
  assert.ok(manualOpen);
  assert.doesNotMatch(manualOpen, /hasSidebarOnboardingWelcome/);
  assert.match(manualOpen, /isWelcomeQuery/);
  assert.match(hook, /const handledWelcomeBoards = useRef<Record<number, boolean>>\(\{\}\);/);
  assert.match(hook, /const welcomeOpen = !embeddedTicketPath && welcomeBoardId > 0 && hasSidebarOnboardingWelcome\(welcomeBoardId\) && !handledWelcomeBoards\.current\[welcomeBoardId\];/);
  assert.match(hook, /if \(!manualOpen && welcomeOpen\) handledWelcomeBoards\.current\[welcomeBoardId\] = true;/);
});
