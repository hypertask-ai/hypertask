const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const flagKey = "htpr-9688-ai-settings-owner-check";
const teamId = "fixture-inne-team";
const ownerUserId = 101;
const memberUserId = 202;
const ownerAccountId = "fixture-owner-account";

function providerRoute({ owner }) {
  const users = {
    [ownerUserId]: { id: ownerUserId, accountId: ownerAccountId, ...owner },
    [memberUserId]: { id: memberUserId, accountId: "fixture-member-account", displayName: "Fixture Member", email: "member@example.test" },
  };
  const prisma = {
    user: { findUnique: async ({ where }) => users[where.id] ?? null },
    team: {
      findFirst: async ({ where }) => {
        assert.equal(where.id, teamId);
        return { aiProviderSettings: {}, googleAccountId: ownerAccountId, googleAccount: { userId: ownerUserId } };
      },
      findUnique: async () => ({ id: teamId }),
    },
  };
  return (sessionUserId) => loadModule("src/pages/api/teams/aiProviderSettings.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: sessionUserId }) },
    "@/app/api/ai/_lib/byokKeys": { getOpenAiOnlyDefaultContext: async () => ({ openaiOnlyDefaultEnabled: false, hasDirectOpenAiKey: false, hasClaudeRoute: false }) },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async () => null },
  }).default;
}

async function getProviders(handler) {
  let status;
  let body;
  const res = { status(value) { status = value; return res; }, json(value) { body = value; return res; }, setHeader() {} };
  await handler({ method: "GET", headers: {}, query: { teamId } }, res);
  return { status, body };
}

test("provider settings tells the team owner they can manage", async () => {
  const route = providerRoute({ owner: { displayName: "Fixture Owner", email: "owner@example.test" } });
  const { status, body } = await getProviders(route(ownerUserId));
  assert.equal(status, 200);
  assert.equal(body.canManage, true);
  assert.equal(body.ownerName, null);
});

test("provider settings names the team owner for a member", async () => {
  const route = providerRoute({ owner: { displayName: "Fixture Owner", email: "owner@example.test" } });
  const { status, body } = await getProviders(route(memberUserId));
  assert.equal(status, 200);
  assert.equal(body.canManage, false);
  assert.equal(body.ownerName, "Fixture Owner");
});

test("provider settings falls back to the owner's email without a display name", async () => {
  const route = providerRoute({ owner: { displayName: "  ", email: "owner@example.test" } });
  const { body } = await getProviders(route(memberUserId));
  assert.equal(body.ownerName, "owner@example.test");
});

const providers = [
  { key: "openai", label: "OpenAI", chinaHosted: false, enabled: true },
  { key: "anthropic", label: "Anthropic", chinaHosted: false, enabled: true },
];

async function mountAiModels(t, { flag, browserUserId, server }) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://app.hypertask.ai/settings" });
  const previous = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(global, key));
    Object.defineProperty(global, key, { configurable: true, writable: true, value });
  }
  const hook = loadModule("src/hooks/useTeamAiProviders.ts", { "@tanstack/react-query": { useQuery: () => ({}) }, axios: { default: {} } });
  const providerState = { canManage: server.canManage, gdprSafeMode: false, isLoading: false, ownerName: server.ownerName, providers };
  const box = ({ children }) => React.createElement("section", null, children);
  const Section = loadModule("src/components/Modals/Settings/AiModelsSection.tsx", {
    axios: { default: {} },
    "@tanstack/react-query": { useQueryClient: () => ({ setQueryData() {} }) },
    "react-hot-toast": { default: { error() {} } },
    "@/store": { currentUserAtom: {} },
    "@/lib/state": { useRecoilValue: () => ({ id: browserUserId, accountId: "fixture-browser-account" }) },
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey ? flag : true },
    "@/lib/flags/keys": { HTPR_7939_GROK_GEMINI4_MODELS_FLAG: "htpr-7939-grok-gemini4-models" },
    "@/hooks/useTeamAiProviders": { ...hook, useTeamAiProviders: () => providerState },
    "./SettingsCard": { default: box },
    "./SettingsSectionShell": { default: box },
    "./SettingsToggle": { default: ({ checked, disabled, inputId }) => React.createElement("input", { type: "checkbox", id: inputId, checked, disabled, readOnly: true }) },
    "./useSettingsTeam": { useSettingsTeam: () => ({ ownerAndMembers: { owner: { id: ownerUserId }, members: [] }, team: { id: teamId, googleAccountId: ownerAccountId }, teamId }) },
  }).default;
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  await React.act(async () => root.render(React.createElement(Section)));
  t.after(async () => {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  const toggles = [...document.querySelectorAll('input[type="checkbox"]')];
  assert.ok(toggles.length >= providers.length);
  return { toggles, text: document.getElementById("root").textContent };
}

test("AI models unlocks for the server-confirmed owner even when the stored browser user differs", async (t) => {
  const view = await mountAiModels(t, { flag: true, browserUserId: memberUserId, server: { canManage: true, ownerName: null } });
  assert.ok(view.toggles.every((toggle) => !toggle.disabled));
  assert.doesNotMatch(view.text, /Only the team owner/);
});

test("AI models stays locked for a member and names the team owner", async (t) => {
  const view = await mountAiModels(t, { flag: true, browserUserId: ownerUserId, server: { canManage: false, ownerName: "Fixture Owner" } });
  assert.ok(view.toggles.every((toggle) => toggle.disabled));
  assert.match(view.text, /Only the team owner, Fixture Owner, can change this\./);
});

test("AI models hides the owner notice until the server answers", async (t) => {
  const view = await mountAiModels(t, { flag: true, browserUserId: memberUserId, server: { canManage: null, ownerName: null } });
  assert.ok(view.toggles.every((toggle) => toggle.disabled));
  assert.doesNotMatch(view.text, /Only the team owner/);
});

test("AI models keeps the old browser owner check with the flag off", async (t) => {
  const view = await mountAiModels(t, { flag: false, browserUserId: memberUserId, server: { canManage: true, ownerName: null } });
  assert.ok(view.toggles.every((toggle) => toggle.disabled));
  assert.match(view.text, /Only the team owner can change this\./);
});

test("owner check fix ships as an Everyone bugfix", () => {
  const flag = loadModule("src/lib/flags/definitions/htpr-9688-ai-settings-owner-check.ts").default;
  assert.equal(flag.key, flagKey);
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "EVERYONE");
});
