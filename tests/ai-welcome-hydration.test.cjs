const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { hydrateRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const {
  QueryClient,
  QueryClientProvider,
} = require("@tanstack/react-query");
const { createJiti } = require("jiti");
const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const atoms = {
  composeTaskQuestionsTaskIdAtom: Symbol("composeTaskQuestionsTaskIdAtom"),
  currentProjectAtom: Symbol("currentProjectAtom"),
  inViewObjectAtom: Symbol("inViewObjectAtom"),
  taskDetailNonEssentialReadyAtom: Symbol("taskDetailNonEssentialReadyAtom"),
};

test("AI welcome suggestions hydrate before using browser board data", async (t) => {
  const originalRandom = Math.random;
  const previousGlobals = {
    window: global.window,
    document: global.document,
    navigator: global.navigator,
    React: global.React,
    actEnvironment: global.IS_REACT_ACT_ENVIRONMENT,
  };
  const stubbedModules = new Map([
    [path.join(root, "src/hooks/useFlag.tsx"), { useFlag: () => false }],
    [
      path.join(
        root,
        "src/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context.tsx",
      ),
      {
        useAiChatContext: () => ({
          handleSendMessage: () => {},
          isDetailPage: false,
          selectSession: () => {},
          editor: null,
        }),
      },
    ],
    [
      path.join(root, "src/lib/state.tsx"),
      {
        useRecoilValue: (atom) => {
          if (atom === atoms.currentProjectAtom) {
            if (typeof global.window === "undefined") return null;
            return {
              id: 1,
              title: "QA runner board",
              sections: [
                {
                  id: 10,
                  section_title: "Todo",
                  deleted: false,
                  items: [
                    {
                      id: 100,
                      status: "Normal",
                      assignees: [],
                    },
                  ],
                },
              ],
            };
          }
          if (atom === atoms.inViewObjectAtom) return null;
          if (atom === atoms.taskDetailNonEssentialReadyAtom) return true;
          return null;
        },
      },
    ],
    [path.join(root, "src/store/index.ts"), atoms],
    [
      path.join(root, "src/lib/demo/isGuestClient.ts"),
      { isGuestCookieUser: () => false },
    ],
    [
      path.join(root, "src/lib/demo/guestBoardBuild.ts"),
      { isGuestBoardBuild: () => false },
    ],
    [
      path.join(root, "src/components/AI_CHAT/GuestBoardSpotlight.tsx"),
      { GuestBoardSpotlight: () => null },
    ],
    [
      path.join(root, "src/utils/generateTime.ts"),
      { __esModule: true, default: () => "" },
    ],
    [
      path.join(root, "src/components/AI_CHAT/taskSummaryAction.ts"),
      { taskSummaryActionFor: () => null },
    ],
  ]);
  let reactRoot;
  let dom;

  try {
    for (const [filename, exports] of stubbedModules) {
      stubModule(t, filename, exports);
    }
    stubModule(t, "next/navigation", { usePathname: () => "/project?id=1" });
    delete global.window;
    delete global.document;
    delete global.navigator;
    global.React = React;
    Math.random = () => 0.5;

    const jiti = createJiti(__filename, {
      interopDefault: true,
      jsx: true,
      alias: { "@": path.join(root, "src") },
    });
    const { WelcomeScreen } = jiti(
      path.join(root, "src/components/AI_CHAT/WelcomeScreen.tsx"),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const renderWelcomeScreen = () =>
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(WelcomeScreen),
      );
    const serverHtml = renderToString(renderWelcomeScreen());

    dom = new JSDOM(`<div id="root">${serverHtml}</div>`, {
      url: "https://app.hypertask.ai/project?id=1",
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.navigator = dom.window.navigator;
    global.IS_REACT_ACT_ENVIRONMENT = true;

    const recoverableErrors = [];
    const container = dom.window.document.getElementById("root");
    reactRoot = hydrateRoot(
      container,
      renderWelcomeScreen(),
      {
        onRecoverableError: (error) => recoverableErrors.push(error),
      },
    );

    await React.act(async () => {});

    assert.deepEqual(
      recoverableErrors,
      [],
      "board-aware prompts must wait until the server markup has hydrated",
    );
    assert.match(container.textContent, /What's important in my inbox\?/);
  } finally {
    if (reactRoot) await React.act(async () => reactRoot.unmount());
    dom?.window.close();
    Math.random = originalRandom;
    if (previousGlobals.window === undefined) delete global.window;
    else global.window = previousGlobals.window;
    if (previousGlobals.document === undefined) delete global.document;
    else global.document = previousGlobals.document;
    if (previousGlobals.navigator === undefined) delete global.navigator;
    else global.navigator = previousGlobals.navigator;
    if (previousGlobals.React === undefined) delete global.React;
    else global.React = previousGlobals.React;
    if (previousGlobals.actEnvironment === undefined) {
      delete global.IS_REACT_ACT_ENVIRONMENT;
    } else {
      global.IS_REACT_ACT_ENVIRONMENT = previousGlobals.actEnvironment;
    }
  }
});
