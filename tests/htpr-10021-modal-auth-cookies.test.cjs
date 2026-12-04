const assert = require("node:assert/strict");
const test = require("node:test");
const ts = require("typescript");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness(file, overrides = {}, initialCookie = "") {
  const writes = [];
  const document = {
    get cookie() { return initialCookie; },
    set cookie(value) { writes.push(value); },
  };
  const globals = { document };
  const cookies = loadModule("src/lib/clientCookies.ts", {}, { globals });
  const noop = () => undefined;
  const fallback = new Proxy(noop, { get: (_, key) => key === "__esModule" ? true : fallback });
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, noop],
    useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect: noop,
    useRef: (current) => ({ current }), createContext: (value) => ({ Provider: "Provider", value }),
    useContext: (context) => context.value,
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { ...react, default: react },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/lib/clientCookies": cookies,
    "@/lib/configs/auth.config": { default: loadModule("src/lib/configs/auth.config.ts").default },
    "@/lib/auth/slimUserCookie": loadModule("src/lib/auth/slimUserCookie.ts"),
    ...overrides,
  };
  const filename = path.resolve(file);
  const source = ts.transpileModule(ts.sys.readFile(filename), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", "window", "fetch", source)(
    (name) => {
      if (name === "nookies") throw new Error("Unexpected legacy cookie dependency");
      const value = modules[name] ?? fallback;
      return value === fallback ? value : { __esModule: true, ...value };
    }, module, module.exports,
    overrides.window, overrides.fetch,
  );
  return { exports: module.exports, writes, cookies };
}

function elements(tree, predicate) {
  if (!tree) return [];
  if (Array.isArray(tree)) return tree.flatMap((child) => elements(child, predicate));
  if (typeof tree !== "object") return [];
  return [...(predicate(tree) ? [tree] : []), ...elements(tree.props?.children, predicate)];
}

const boardCookie = "previousBoard=project-15%7C%26%7Cundefined; Max-Age=6048000; Path=/";

test("settings board selection remembers the selected board", () => {
  const board = { id: 15, teamId: 2, title: "Board" };
  const h = harness("src/components/Modals/Settings/SettingsBoardPicker.tsx", {
    react: { useState: () => [true, () => {}], useMemo: (fn) => fn() },
    "./useSettingsTeam": { useSettingsTeam: () => ({ project: board, projects: [board], teamId: 2 }) },
    "@/lib/state": { useSetRecoilState: () => () => {} },
  });
  const tree = h.exports.default();
  const [option] = elements(tree, (node) => node.props?.role === "option");
  option.props.onClick();
  assert.deepEqual(h.writes, [boardCookie]);
});

for (const slug of ["focus & plan", undefined]) {
  test(`editing an active smart split updates its remembered URL: ${slug}`, async () => {
    const urls = [];
    const h = harness("src/components/Modals/ViewModals/SmartSplitModal.tsx", {
      axios: { default: { patch: async () => ({ data: { slug } }) } },
      "@tanstack/react-query": { useQueryClient: () => ({ refetchQueries: async () => {} }) },
      "@/lib/state": { useRecoilValue: () => ({ project_view: { user_project_views: [{ appliedView: { id: 3 } }] } }) },
      window: { history: { replaceState: (_, __, url) => urls.push(url) } },
    });
    const tree = h.exports.default({ projectId: 15, view: { id: 3, title: "Focus" }, label: { ai_prompt: "Tasks" }, onClose: async () => {} });
    const [form] = elements(tree, (node) => node.type === "form");
    form.props.onSubmit({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.deepEqual(h.writes, ["previousBoard=; Max-Age=-1; Path=/", ...(slug ? ["previousBoard=project-15%7C%26%7Cfocus%20%26%20plan; Max-Age=6048000; Path=/"] : [])]);
    assert.deepEqual(urls, [slug ? "/project?id=15&view=focus & plan" : "/project?id=15"]);
  });
}

for (const query of ["", "projectId=15&teamTitle=A+%26+B&id=2"]) {
  test(`tutorial launch preserves return parameters: ${query}`, () => {
    const routes = [];
    const h = harness("src/components/PageComponents/Onboarding/Screens/TutorialOnboardingScreen.tsx", {
      "next/navigation": { useSearchParams: () => new URLSearchParams(query), useRouter: () => ({ push: (url) => routes.push(url) }) },
    });
    const tree = h.exports.TutorialOnboardingScreen({ onNextScreen() {} });
    const [start] = elements(tree, (node) => node.props?.text === "Start the 5-minute tutorial");
    start.props.onClick();
    const suffix = query ? "projectId=15&teamTitle=A+%26+B&id=2" : "projectId=&teamTitle=&id=";
    assert.deepEqual(h.writes, [`onboarding_return=${encodeURIComponent(`/onboarding?${suffix}&resumeKey=launch-screen`)}; Max-Age=3600; Path=/`]);
    assert.deepEqual(routes, [`/interactive-onboarding/landing?scene=0&${suffix}&launch=true`]);
  });
}

test("email notification updates persist the slim profile", async () => {
  const user = { id: 42, displayName: "A & B", UserSetting: { notification: false, snippets: ["large"] } };
  const stored = [];
  const h = harness("src/components/sidebars/RightSidebar/Notifications Sidebar/EmailNotificationsSidebar.tsx", {
    "@/lib/state": { useRecoilState: () => [user, (value) => stored.push(value)] },
    axios: { default: { post: async () => ({ status: 200, data: { res: user } }) } },
  });
  h.exports.default().props.onChange();
  await new Promise(setImmediate);
  assert.deepEqual(stored, [user]);
  assert.equal(h.writes.length, 1);
  const value = JSON.parse(decodeURIComponent(h.writes[0].split(";")[0].slice("nookies_user=".length)));
  assert.equal(value.id, 42);
  assert.equal(value.displayName, "A & B");
  assert.equal(value.UserSetting?.snippets, undefined);
  assert.equal(h.writes[0].slice(h.writes[0].indexOf(";")), "; Max-Age=6048000; Path=/");
});

test("funnel cleanup expires all three browser cookies without adding a path", () => {
  const h = harness("src/hooks/General/useAuth.tsx");
  h.exports.deleteFunnelCookies();
  assert.deepEqual(h.writes, [
    "funnel=; Max-Age=-1", "funnel_tutorial_completed=; Max-Age=-1", "is_funnel_user=; Max-Age=-1",
  ]);
});

for (const board of [{ id: 15 }, undefined]) {
  test(`team onboarding remembers a board only when available: ${board?.id}`, async () => {
    let stateIndex = 0;
    const h = harness("src/components/PageComponents/Onboarding/Screens/CreateTeamOnboardingScreen.tsx", {
      react: { default: {}, useState: (initial) => [stateIndex++ === 0 ? "Team" : initial, () => {}] },
      "@/hooks/General/useCurrentUserCheckFromCookies": { default: () => ({ id: 42 }) },
      "@/lib/constants/constants": { companySizeOptions: ["Small"], companyRoleOptions: ["Owner"] },
      "next/navigation": { useSearchParams: () => new URLSearchParams(), useRouter: () => ({ replace() {} }) },
      axios: { default: { post: async () => ({ status: 200, data: { response: { Team: { id: "2", title: "Team" } } } }) } },
      fetch: async () => ({ ok: true, json: async () => board ? [board] : [] }),
    });
    const tree = h.exports.default();
    const [start] = elements(tree, (node) => node.props?.text === "Continue");
    await start.props.onClick();
    assert.deepEqual(h.writes, board ? [boardCookie] : []);
  });
}

for (const replacement of [{ id: 15 }, null]) {
  test(`archiving the active board remembers its replacement: ${replacement?.id}`, async () => {
    let stateIndex = 0;
    const project = { id: 9, title: "Old board" };
    const h = harness("src/components/Modals/Settings/BoardLifecycleSettings.tsx", {
      react: { useState: (initial) => [stateIndex++ === 0 ? "archive" : initial, () => {}], useMemo: (fn) => fn(), useCallback: (fn) => fn },
      "@/lib/state": { useRecoilValue: () => project, useSetRecoilState: () => () => {} },
      "./useSettingsTeam": { useSettingsTeam: () => ({ project, teamId: 2 }) },
      "@tanstack/react-query": { useQuery: () => ({ data: [], refetch: async () => {} }), useQueryClient: () => ({ refetchQueries: async () => {} }) },
      "@/lib/boardManagement": { archivedProjectsForTeam: () => [], canManageBoardLifecycle: () => true, canLeaveBoard: () => false },
      "@/components/Modals/commands/confirmArchiveBoard": { default: "ArchiveDialog" },
    });
    const [dialog] = elements(h.exports.default(), (node) => node.type === "ArchiveDialog");
    dialog.props.onClose({ data: { firstProject: replacement } });
    await new Promise(setImmediate);
    assert.deepEqual(h.writes, replacement ? [boardCookie] : ["previousBoard=; Max-Age=-1; Path=/"]);
  });
}

for (const theme of ["", "theme=graphite", "theme=unknown"]) {
  test(`email login preserves existing themes and writes auth cookies: ${theme}`, async () => {
    const routes = [];
    const user = { id: 42, displayName: "A & B", UserSetting: { snippets: ["large"] } };
    const h = harness("src/hooks/General/useAuth.tsx", {
      "@/lib/state": { useRecoilState: () => [null, () => {}], recoilPersist: () => ({ persistAtom: () => {} }) },
      "@/state": { recoilPersist: () => ({ persistAtom: () => {} }) },
      "recoil-persist": { recoilPersist: () => ({ persistAtom: () => {} }) },
      "./useCurrentUserCheckFromCookies": { default: () => user },
      "@/lib/contexts/mobileContext": { MobileViewContext: { value: false } },
      "@/lib/contexts/mobileBlockingContext": { useMobileBlocking: () => ({ showMobileOverlay() {} }) },
      "@tanstack/react-query": { useQuery: () => ({}), useQueryClient: () => ({ invalidateQueries() {}, refresh() {} }) },
      "next/navigation": { useSearchParams: () => new URLSearchParams("client_id=test&redirect_uri=test"), useRouter: () => ({ refresh() {}, push: (url) => routes.push(url) }) },
      window: { location: { search: "" } },
    }, theme);
    const provider = h.exports.AuthProvider({ authenticatedUserId: 42, children: null });
    await provider.props.value.loginWithEmail({ userData: user, prevBoard: { id: 15 }, isNewUser: false });
    assert.deepEqual(h.writes, [
      "funnel=; Max-Age=-1", "funnel_tutorial_completed=; Max-Age=-1", "is_funnel_user=; Max-Age=-1",
      "previousBoard=project-15%7C%26%7Cundefined; Max-Age=604800; Path=/",
      ...(theme ? [] : ["theme=system; Max-Age=604800; Path=/"]),
      `nookies_user=${encodeURIComponent(JSON.stringify({ ...user, UserSetting: {}, notificationPreference: "direct" }))}; Max-Age=604800; Path=/`,
    ]);
    assert.deepEqual(routes, ["/project?id=15"]);
  });
}

for (const [cookie, expected] of [["previousBoard=project-15%7C%26%7Cfocus", 15], ["", 8], ["previousBoard=invalid", 8]]) {
  test(`compose board selection decodes browser cookies and retains recency fallback: ${cookie}`, () => {
    const h = harness("src/lib/ai/composeTask.ts", {}, cookie);
    const boardId = h.exports.composeTaskBoardId("/", h.cookies.parseClientCookies().previousBoard, { 7: 100, 8: 200 });
    const { resolveComposeBoardTarget } = loadModule("src/components/Modals/commands/HTC/composeBoardTarget.ts");
    assert.deepEqual(resolveComposeBoardTarget({ url: "/", lastUsedBoardId: boardId }), { boardId: expected, showChip: true });
    assert.deepEqual(h.writes, []);
  });
}
