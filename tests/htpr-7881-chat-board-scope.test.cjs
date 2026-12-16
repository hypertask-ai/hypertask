const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");
const { load } = require("./task-route-loader.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const FLAG = "htpr-7881-chat-board-scope";

const boardSkill = {
  slug: "board-review",
  name: "Board review",
  description: "Review the board",
  body: "Check the board",
  isProject: true,
};

const personalSkill = {
  slug: "my-todo",
  name: "My todo",
  description: "Sort my tasks",
  body: "Sort them",
  isProject: false,
};

function slashSkills() {
  return loader({ "lucide-react": { Sparkles: () => null } })("src/lib/skills/slashSkills.ts");
}

async function renderMenu({ enabled, mode = "ai-chat", getProjectId, currentProjectId = 15, skills = [] }) {
  const calls = [];
  const view = mount();
  const loadUi = loader({
    "@/hooks/useFlag": { useFlag: (key) => enabled && key === FLAG },
    "@/lib/state": { useRecoilState: () => [{ id: currentProjectId }, () => {}] },
    "@/store": { currentProjectAtom: "currentProject" },
    "@/assets/AILogo.png": { default: { src: "ai.png" } },
    "@/lib/skills/slashSkills": {
      ...slashSkills(),
      fetchSlashSkills: async (projectId) => {
        calls.push(projectId);
        return skills;
      },
    },
  });
  const CommandsList = loadUi("src/components/RTE/Extensions/SlashCommands/CommandsList.tsx").default;
  const storage = { mode };
  if (getProjectId !== undefined) storage.getProjectId = getProjectId;
  const editor = { storage: { slashCommands: storage } };
  await React.act(async () => {
    view.render(
      React.createElement(CommandsList, {
        editor,
        range: { from: 1, to: 2 },
        query: "",
        items: [],
        command: () => {},
      }),
    );
  });
  await React.act(async () => {
    await Promise.resolve();
  });
  return {
    calls,
    text: () => view.container.textContent,
    hint: () => view.container.querySelector("[data-slash-pick-board-hint]"),
    items: () => [...view.container.querySelectorAll("li")],
    close: () => view.close(),
  };
}

test("chat board scope is an Owner and QA feature flag", () => {
  const flag = loader()("src/lib/flags/definitions/htpr-7881-chat-board-scope.ts").default;
  assert.equal(flag.key, FLAG);
  assert.equal(flag.kind, "feature");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
});

test("flag Off keeps the existing chat slash menu and shows no pick-board hint", async () => {
  const menu = await renderMenu({ enabled: false, getProjectId: () => 42, skills: [boardSkill] });
  try {
    assert.deepEqual(menu.calls, [42]);
    assert.equal(menu.hint(), null);
    assert.match(menu.text(), /\/board-review/);
  } finally {
    menu.close();
  }
  const empty = await renderMenu({ enabled: false, getProjectId: () => undefined, currentProjectId: 15, skills: [] });
  try {
    assert.deepEqual(empty.calls, [undefined]);
    assert.equal(empty.hint(), null);
    assert.equal(empty.text(), "");
  } finally {
    empty.close();
  }
});

for (const getProjectId of [() => null, () => undefined]) {
  test(`flag On with All boards keeps personal scope, passes null, and shows the pick-board hint (${getProjectId()})`, async () => {
    const menu = await renderMenu({ enabled: true, getProjectId, currentProjectId: 15, skills: [] });
    try {
      assert.deepEqual(menu.calls, [null]);
      assert.equal(menu.hint().textContent.trim(), "Pick a board to see board skills");
      assert.equal(menu.items().length, 0);
    } finally {
      menu.close();
    }
  });
}

test("flag On with All boards shows the hint beside personal skills", async () => {
  const menu = await renderMenu({ enabled: true, getProjectId: () => null, skills: [personalSkill] });
  try {
    assert.deepEqual(menu.calls, [null]);
    assert.ok(menu.hint());
    assert.match(menu.text(), /\/my-todo/);
  } finally {
    menu.close();
  }
});

test("flag On with a picked board loads that board's skills and hides the hint", async () => {
  const menu = await renderMenu({ enabled: true, getProjectId: () => 42, skills: [personalSkill, boardSkill] });
  try {
    assert.deepEqual(menu.calls, [42]);
    assert.equal(menu.hint(), null);
    assert.match(menu.text(), /\/my-todo/);
    assert.match(menu.text(), /\/board-review/);
    assert.match(menu.text(), /Review the board/);
  } finally {
    menu.close();
  }
});

test("flag On leaves comment slash skills on the open board with no chat hint", async () => {
  const menu = await renderMenu({ enabled: true, mode: "create-comment", currentProjectId: 15, skills: [personalSkill] });
  try {
    assert.deepEqual(menu.calls, [15]);
    assert.equal(menu.hint(), null);
    assert.match(menu.text(), /\/my-todo/);
  } finally {
    menu.close();
  }
});

test("full-screen chat board scope feeds the composer slash project id", () => {
  const state = read("src/hooks/MultiPages/AIChat/useAiChatState.ts");
  assert.match(state, /const fullScreenProjectId = fullScreenChatScope \?\? undefined;/);
  assert.match(state, /const scopedProjectId = isFullScreenChat\s*\?\s*fullScreenProjectId\s*:\s*dockedProjectId;/);
  assert.match(state, /projectId: scopedProjectId/);
  const tiptap = read("src/hooks/MultiPages/AIChat/useAiTiptap.ts");
  assert.match(tiptap, /SlashCommands\("ai-chat", undefined, \(\) => projectIdRef\.current\)/);
  const list = read("src/components/RTE/Extensions/SlashCommands/CommandsList.tsx");
  assert.match(list, /getProjectId\(\) \?\? null/);
});

test("a hidden board's skills stay blocked by the skills API", async () => {
  const calls = [];
  const route = load("src/app/api/ai/skills/route.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findFirst: async (query) => {
            calls.push(["access", query]);
            return null;
          },
        },
        aI_Skill: {
          findMany: async () => {
            calls.push(["list"]);
            return [{ slug: "secret", name: "Secret", enabled: true, projectId: 42 }];
          },
        },
      },
    },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ id: 985 }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ members: { some: { userId } } }) },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => assert.fail("no session lookup") },
    "@/lib/agentRuns/model": {},
    "@/lib/ai/prompts/registry": { renderPrompt: () => "" },
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  });
  const response = await route.GET(new NextRequest("https://app.hypertask.ai/api/ai/skills?projectId=42"));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Project not found or access denied" });
  assert.deepEqual(calls.map(([kind]) => kind), ["access"]);
});

test("fetchSlashSkills asks for the picked board and returns nothing when the board is denied", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  const requested = [];
  global.fetch = async (url) => {
    requested.push(url);
    return { ok: false, status: 404, json: async () => ({ error: "Project not found or access denied" }) };
  };
  const { fetchSlashSkills, invalidateSlashSkills } = slashSkills();
  invalidateSlashSkills();
  assert.deepEqual(await fetchSlashSkills(42), []);
  assert.deepEqual(requested, ["/api/ai/skills?projectId=42"]);
  const personal = [];
  global.fetch = async (url) => {
    personal.push(url);
    return { ok: true, json: async () => ({ skills: [] }) };
  };
  invalidateSlashSkills();
  assert.deepEqual(await fetchSlashSkills(null), []);
  assert.deepEqual(personal, ["/api/ai/skills"]);
});
