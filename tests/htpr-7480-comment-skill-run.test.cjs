const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const skill = { slug: "deeper", name: "Deeper", description: "Think deeply", isProject: true };

async function pick({ mode = "create-comment", base = false, keyboard = false, targetId = "comment-input", query = "", skills = [skill] } = {}) {
  const view = mount();
  const events = [];
  const runs = [];
  let writer = false;
  let trigger;
  const range = { from: 8, to: 12 };
  let content = "Before /dee after";
  const target = document.createElement("div");
  if (mode === "read-edit-comments") target.className = "comment-edit-container";
  else target.id = targetId;
  const SlashCommands = loader({
    "./items": { default: () => [] },
    "./RenderCommands": { default: () => ({}) },
  })("src/components/RTE/Extensions/SlashCommands/SlashCommands.tsx").default;
  const slashCommands = SlashCommands(mode, targetId).config.addStorage();
  const dom = document.createElement("div");
  target.append(dom);
  document.body.append(target);
  const editor = {
    storage: { slashCommands }, view: { dom },
    getText: () => content,
    state: { doc: { textBetween: () => " " } },
    chain() {
      return {
        focus() { return this; },
        deleteRange(value) { assert.deepEqual(value, range); content = content.slice(0, 7) + content.slice(11); return this; },
        insertContent(value) { content = content.slice(0, 7) + value + content.slice(7); return this; },
        run() { return true; },
      };
    },
  };
  const onEvent = ({ detail }) => events.push({ targetId: detail.targetId, slug: detail.skill.slug, name: detail.skill.name });
  window.addEventListener("comment-slash-skill", onEvent);
  const load = loader({
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/keys": {},
    "@/lib/state": { useRecoilState: () => [{ id: 7049 }, () => {}], useSetRecoilState: () => () => {} },
    "@/store": { currentProjectAtom: "project" },
    "@/assets/AILogo.png": { default: { src: "ai.png" } },
    "@/lib/skills/slashSkills": {
      ...loader()("src/lib/skills/slashSkills.ts"),
      fetchSlashSkills: async () => skills,
    },
    "@/hooks/MultiPages/AIChat/useCommentToAiChat": { useCommentToAiChat: () => ({
      editTicketWithAi: () => assert.fail("Skill pick must not open sidebar chat"),
      runCommentSkill: async (taskId, prompt, text) => { runs.push({ taskId, prompt, text }); return true; },
    }) },
    "@/models/enums": { CommandMode: { Command: "command" } },
    "@/hooks/MultiPages/useClickOutside": { default: () => {} },
    "./Components/EmojiGifPicker": { OPEN_EMOJI_GIF_PICKER_EVENT: "emoji" },
    "../PageComponents/TaskDetail/TopRow/CreateSummaryButton": { AI_TASK_WRITER_EVENT: "ai-task-writer-trigger" },
    "@/components/PageComponents/TaskDetail/TopRow/CreateSummaryButton": {
      AI_TASK_WRITER_EVENT: "ai-task-writer-trigger",
    },
  });
  const CommandsList = load("src/components/RTE/Extensions/SlashCommands/CommandsList.tsx").default;
  const { useTaskDetailEditorEvents } = load("src/components/RTE/useTaskDetailEditorEvents.tsx");
  function Events() {
    useTaskDetailEditorEvents({
      editor, mode, id: targetId, currentTask: { id: 123 }, divIds: {}, suggestReplyAbortRef: {},
      setShouldShowAITaskWriter: value => { writer = value; },
      setAiTriggerData: value => { trigger = value; },
    });
    return null;
  }
  const ref = React.createRef();
  const props = {
    ref, editor, range, query, items: base ? [{ title: "Bold", icon: () => null, command: () => { content = "bold"; } }] : [],
    command: item => item.command({ editor, range, mode, currentProjectId: item.currentProjectId }),
  };
  try {
    await React.act(async () => { view.render(React.createElement(React.Fragment, null, React.createElement(Events), React.createElement(CommandsList, props))); });
    if (!base) {
      const enabledSkills = mode === "create-comment" || mode === "ai-chat" || (mode === "read-edit-comments");
      const expected = enabledSkills ? skills.filter(skill => ["SKILL", `/${skill.slug}`, skill.slug, skill.name].some(value => value.toLowerCase().includes(query.toLowerCase()))).map(skill => `/${skill.slug}`) : [];
      assert.deepEqual([...view.container.querySelectorAll("li h3:last-child")].map(item => item.textContent), expected, "Menu contains exactly the fetched skill items");
    }
    const item = view.container.querySelector("li");
    if (item) React.act(() => keyboard
      ? ref.current.onKeyDown({ event: { key: "Enter" } })
      : item.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })));
    if (events.length) {
      assert.equal(writer, false, "comment skills run in the sidebar instead of the inline writer");
      assert.equal(trigger, undefined);
      assert.equal(runs.length, 1, "the targeted comment editor runs the skill once");
      assert.deepEqual([runs[0].taskId, runs[0].text], [123, ""]);
      assert.match(runs[0].prompt, new RegExp(`Skill: ${events[0].name}`));
      assert.match(runs[0].prompt, /Comment draft:\nBefore  after/);
    }
    return { content, events, visible: Boolean(item) };
  } finally { view.close(); }
}

test("comment skill picks remove only the slash query and run the skill for that editor with the draft", async () => {
  for (const mode of ["create-comment", "read-edit-comments"]) for (const keyboard of [false, true]) {
    const targetId = mode === "create-comment" ? "comment-input" : "comment-2";
    assert.deepEqual(await pick({ mode, keyboard, targetId }), {
      content: "Before  after", events: [{ targetId, slug: "deeper", name: "Deeper" }], visible: true,
    });
  }
});

test("AI-chat skill picks keep inserting text", async () => {
  assert.deepEqual(await pick({ mode: "ai-chat" }), { content: "Before /deeper  after", events: [], visible: true });
  assert.deepEqual(await pick({ mode: "read-edit-description" }), { content: "Before /dee after", events: [], visible: false });
});

test("non-skill commands and untargeted editors keep their original command behavior", async () => {
  assert.deepEqual(await pick({ base: true }), { content: "bold", events: [], visible: true });
  assert.deepEqual(await pick({ targetId: "" }), { content: "Before /deeper  after", events: [], visible: true });
});

test("edited-comment skill picks target the editor id even when the comment wrapper has no id", async () => {
  assert.deepEqual(await pick({ mode: "read-edit-comments", targetId: "comment-7480", skills: [{ ...skill, slug: "qa-7480-check" }] }), {
    content: "Before  after", events: [{ targetId: "comment-7480", slug: "qa-7480-check", name: "Deeper" }], visible: true,
  });
});

test("comment slash menu lists only fetched skills and adds nothing to an empty list", async () => {
  for (const mode of ["create-comment", "read-edit-comments"]) {
    assert.deepEqual(await pick({ mode, skills: [] }), {
      content: "Before /dee after", events: [], visible: false,
    });
    assert.deepEqual(await pick({ mode, query: "Improve Readability" }), {
      content: "Before /dee after", events: [], visible: false,
    });
  }
});

test("task detail passes its event target id through Tiptap into slash command storage", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(read("src/components/RTE/useTaskDetailEditorState.tsx"), /useTiptap\(\{\s*mode,\s*editorId: id,/);
  assert.match(read("src/components/RTE/Tiptap.ts"), /SlashCommands\(mode, editorId, \(\) => skillProjectIdRef\.current\)/);
});

test("skill prompts reach AITaskWriter rather than the draft editor that drops initialPrompt", () => {
  const { taskDetailEditorPresentation } = loader({
    "@/lib/taskDetailInboxFlow": {},
    "@/utils/helperFunctions/isContentCarouselImage": {},
  })("src/components/RTE/taskDetailEditorPresentation.tsx");
  for (const mode of ["create-comment", "read-edit-comments"]) for (const commentSkillRun of [false, true]) for (const mobileExistingEditOpen of [false, true]) {
    for (const initialPrompt of ["/deeper ", "rewrite this", ""]) {
      const result = taskDetailEditorPresentation({
        mode, commentSkillRun, mobileExistingEditOpen, shouldShowAiTaskWriter: true,
        getDefaultMode: () => "WriteWithAI", shouldShowInlineDraftAiRef: {},
        currentTask: { title: "QA", description_: { content: "Ticket body" } },
        aiTriggerData: { autoTrigger: true, initialPrompt },
      });
      const skillWriter = commentSkillRun && initialPrompt === "/deeper ";
      assert.equal(result.shouldShowFullAiTaskWriter, skillWriter);
      assert.equal(result.shouldShowInlineDraftAi, !skillWriter);
      if (skillWriter) assert.deepEqual(result.taskWriterOpening, { autoTrigger: true, initialPrompt: "/deeper " });
    }
  }
});

test("writer prompt retains the slash token until the server expands the chosen skill", async () => {
  const load = loader({ "./skillAccess": { AccountSkillAccessError: class extends Error {} } });
  const { buildTaskWriterPrompt } = load("src/lib/ai/autoDescriptionSuggestion.ts");
  const { resolveSkills } = load("src/app/api/ai/_lib/skills.ts");
  const view = mount();
  const previousParser = global.DOMParser;
  const previousFetch = global.fetch;
  global.DOMParser = window.DOMParser;
  let payload;
  global.fetch = async (url, options) => {
    assert.equal(url, "/api/ai/task-writer");
    payload = JSON.parse(options.body);
    return { ok: true, body: { getReader: () => ({ read: async () => ({ done: true }) }) } };
  };
  const useAITaskWriter = loader({
    "@/hooks/General/useCurrentBoardBilling": { useCurrentBoardBilling: () => null },
    "@/lib/byokSelectedProviderGate": { shouldBlockAiDueToByokProvider: () => false },
    "@/utils/helperFunctions/helperFunctions": {},
    "@/utils/helperFunctions/getFileTypeFromUrl": {},
    "@/lib/deriveCurrentBoardBilling": {},
  })("src/hooks/MultiPages/AiWriter/useAiTaskWriter.ts").default;
  let writer;
  function Writer() {
    writer = useAITaskWriter({ id: 7049, teamId: "qa" }, { id: "qa", source: "qa" }, "WriteWithAI", undefined, [], "Comment draft", { id: 123, description_: { content: "Ticket body" } }, null);
    return null;
  }
  try {
    view.render(React.createElement(Writer));
    await React.act(async () => { await writer.sendAIRequest(buildTaskWriterPrompt("/deeper ", "QA ticket")); });
    assert.equal(payload.projectId, 7049);
    assert.deepEqual(payload.taskIds, [123]);
    assert.match(payload.PROMPT, /Original Description: Ticket body/);
    assert.match(payload.PROMPT, /\n\/deeper $/);
  } finally {
    global.fetch = previousFetch;
    global.DOMParser = previousParser;
    view.close();
  }
  const result = await resolveSkills(payload.PROMPT, { userId: 985, projectId: payload.projectId }, async (slugs, context) => {
    assert.deepEqual(slugs, ["deeper"]);
    assert.deepEqual(context, { userId: 985, projectId: 7049 });
    return [{ id: 1, slug: "deeper", name: "Deeper", body: "Explore carefully", projectId: 7049, userId: null }];
  });
  assert.deepEqual(result.skills.map(item => item.slug), ["deeper"]);
  assert.match(result.systemPromptAddition, /Explore carefully/);
  assert.doesNotMatch(result.cleanedText, /\/deeper/);
});
