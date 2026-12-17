const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const guideFlag = "htpr-10417-sidebar-onboarding";
test("the prompt points agents at getting-started read-only first", () => {
  const { AGENT_ONBOARDING_PROMPT, AGENT_GETTING_STARTED_URL, COPY_FEEDBACK_MS } = loadModule("src/lib/onboarding/agentPromptCopy.ts");
  assert.equal(AGENT_GETTING_STARTED_URL, "https://app.hypertask.ai/getting-started.md");
  assert.ok(AGENT_ONBOARDING_PROMPT.includes(AGENT_GETTING_STARTED_URL));
  assert.match(AGENT_ONBOARDING_PROMPT, /read-only first/);
  assert.equal(COPY_FEEDBACK_MS, 1500);
});
async function withGuide({ onSend = async () => true }, run) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=15" });
  const copied = [];
  Object.defineProperty(dom.window.navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { copied.push(text); } } });
  const keys = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT", "fetch"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const requests = [];
  const screen = {};
  let closed = 0;
  const values = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true, fetch: async (url, init) => { requests.push([url, init?.method]); return { ok: true }; } };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  const { OnboardingSidebarGuide } = loadModule("src/components/AI_CHAT/OnboardingSidebarGuide.tsx", {
    "@/hooks/useFlag": { useFlag: (key) => key === guideFlag },
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: () => undefined }) },
    "@/hooks/useConnectAgentOverlay": { useConnectAgentOverlay: () => ({ open: true, blocked: true, close: async () => { closed += 1; } }) },
    "@/components/PageComponents/Onboarding/Screens/ConnectAIOnboardingScreen": { ConnectAIOnboardingScreen: (props) => { Object.assign(screen, props); return React.createElement("div", { id: "connect-screen" }); } },
  });
  const { createRoot } = require("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root"));
  const button = (name) => dom.window.document.querySelector(`button[aria-label="${name}"]`);
  const click = async (name) => {
    assert.ok(button(name), `button ${name}`);
    await React.act(async () => { button(name).dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); await new Promise((resolve) => setImmediate(resolve)); });
  };
  try {
    await React.act(async () => { root.render(React.createElement(OnboardingSidebarGuide, { projectId: 15, userId: 985, onSend, fallback: null })); });
    await click("Connect my coding agent");
    await run({ document: dom.window.document, button, click, copied, requests, screen, closed: () => closed });
  } finally {
    await React.act(async () => root.unmount());
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
  }
}
test("Copy prompt copies the agent prompt and shows Copied for 1.5 seconds", async (t) => {
  const { AGENT_ONBOARDING_PROMPT } = loadModule("src/lib/onboarding/agentPromptCopy.ts");
  await withGuide({}, async ({ document, button, click, copied }) => {
    assert.ok(document.body.textContent.includes("One-prompt setup"));
    assert.ok(document.body.textContent.includes("Paste into Claude Code, Codex, or Cursor"));
    assert.ok(document.getElementById("connect-screen"));
    assert.equal(button("Copy agent prompt").textContent, "Copy prompt");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await click("Copy agent prompt");
    assert.deepEqual(copied, [AGENT_ONBOARDING_PROMPT]);
    assert.equal(button("Copy agent prompt").textContent, "Copied");
    await React.act(async () => t.mock.timers.tick(1499));
    assert.equal(button("Copy agent prompt").textContent, "Copied");
    await React.act(async () => t.mock.timers.tick(1));
    assert.equal(button("Copy agent prompt").textContent, "Copy prompt");
    t.mock.timers.reset();
  });
});
test("connecting collapses setup, stops the connect screen and offers Start first task", async () => {
  const sent = [];
  await withGuide({ onSend: async (prompt) => { sent.push(prompt); return true; } }, async ({ document, button, click, requests, screen, closed }) => {
    await React.act(async () => { screen.onConnected(); });
    assert.equal(document.getElementById("connect-screen"), null);
    assert.deepEqual(requests, []);
    assert.ok(document.body.textContent.includes("Agent connected"));
    assert.equal(document.querySelector("details").open, false);
    assert.ok(document.querySelector("summary").textContent.includes("Setup · connected"));
    assert.ok(button("Copy agent prompt"));
    assert.ok(button("Dismiss guide"));
    await click("Start first task");
    assert.deepEqual(sent, ["Show me my board and suggest my first task."]);
    assert.deepEqual(requests, [["/api/users/ai-connection-status?mode=overlay", "POST"]]);
    assert.equal(closed(), 1);
  });
});
