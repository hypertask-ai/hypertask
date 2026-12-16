const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const noop = () => {};
const FLAG = "htpr-7612-comment-slash-sidebar";

test("comment skill prompt combines skill name and instructions, ticket context and comment draft", () => {
  const { buildCommentSkillPrompt } = loader()("src/lib/skills/commentSlashPrompt.ts");
  const prompt = buildCommentSkillPrompt({
    skill: {
      slug: "deeper",
      name: "Deeper review",
      description: "Think deeply",
      body: "Read the ticket carefully.\nList the missing acceptance checks.",
    },
    task: {
      title: "Slash skills send comment context",
      ticketNumber: "HTPR-7612",
      uniqueIndex: 7612,
      description_: { content: "<p>Ticket <strong>body</strong>.</p>" },
    },
    commentDraft: "Please review this draft before I post it.",
  });
  assert.match(prompt, /Skill: Deeper review/);
  assert.match(prompt, /Read the ticket carefully\./);
  assert.match(prompt, /List the missing acceptance checks\./);
  assert.match(prompt, /Ticket: HTPR-7612: Slash skills send comment context/);
  assert.match(prompt, /Ticket description:\nTicket body\./);
  assert.match(prompt, /Comment draft:\nPlease review this draft before I post it\./);
  assert.doesNotMatch(prompt, /\/deeper/);
});

async function pickSkill({ flag, mode = "create-comment", keyboard = false } = {}) {
  const view = mount();
  const aiEvents = [];
  const slashEvents = [];
  const runs = [];
  let writer = true;
  let trigger;
  let content = "Before /dee after";
  const range = { from: 7, to: 11 };
  const editor = {
    storage: { slashCommands: { mode, editorId: "comment-editor" } },
    view: { dom: document.createElement("div") },
    getText: () => content,
    state: { doc: { textBetween: () => " " } },
    chain() {
      return {
        focus() { return this; },
        deleteRange(value) {
          assert.deepEqual(value, range);
          content = content.slice(0, range.from) + content.slice(range.to);
          return this;
        },
        insertContent(value) { content = content.slice(0, range.from) + value + content.slice(range.from); return this; },
        run() { return true; },
      };
    },
  };
  const skill = {
    slug: "deeper",
    name: "Deeper review",
    description: "Think deeply",
    body: "Read the ticket carefully.",
    isProject: true,
  };
  const mocks = {
    "@/hooks/useFlag": { useFlag: key => flag && key === FLAG },
    "@/lib/flags/definitions/htpr-7612-comment-slash-sidebar": { HTPR_7612_COMMENT_SLASH_SIDEBAR_FLAG: FLAG },
    "@/lib/flags/keys": {},
    "@/lib/state": {
      useRecoilState: () => [{ id: 7049 }, () => {}],
      useSetRecoilState: () => () => {},
      useRecoilValue: () => false,
    },
    "@/store": { currentProjectAtom: "project", showCommandsAtom: "commands" },
    "@/assets/AILogo.png": { default: { src: "ai.png" } },
    "@/lib/skills/slashSkills": {
      ...loader()("src/lib/skills/slashSkills.ts"),
      fetchSlashSkills: async () => [skill],
    },
    "@/hooks/MultiPages/AIChat/useCommentToAiChat": {
      useCommentToAiChat: () => ({
        editTicketWithAi: () => assert.fail("A comment slash skill must not edit the ticket from chat"),
        runCommentSkill: async (taskId, prompt, text) => {
          runs.push({ taskId, prompt, text });
          return true;
        },
      }),
    },
    "@/models/enums": { CommandMode: { Command: "command" } },
    "@/hooks/MultiPages/useClickOutside": { default: noop },
    "./Components/EmojiGifPicker": { OPEN_EMOJI_GIF_PICKER_EVENT: "emoji" },
    "../PageComponents/TaskDetail/TopRow/CreateSummaryButton": { AI_TASK_WRITER_EVENT: "ai-task-writer-trigger" },
    "@/components/PageComponents/TaskDetail/TopRow/CreateSummaryButton": { AI_TASK_WRITER_EVENT: "ai-task-writer-trigger" },
    "@/lib/errors/userError": { notifyError: noop },
    "@/utils/helperFunctions/TaskDetail": { wrapBlockQuote: text => text },
  };
  const load = loader(mocks);
  const CommandsList = load("src/components/RTE/Extensions/SlashCommands/CommandsList.tsx").default;
  const { useTaskDetailEditorEvents } = load("src/components/RTE/useTaskDetailEditorEvents.tsx");
  function Events() {
    useTaskDetailEditorEvents({
      editor,
      mode,
      id: "comment-editor",
      currentTask: {
        id: 123,
        title: "Slash skills send comment context",
        ticketNumber: "HTPR-7612",
        uniqueIndex: 7612,
        description_: { content: "<p>Ticket body</p>" },
      },
      divIds: {},
      suggestReplyAbortRef: {},
      setShouldShowAITaskWriter: value => { writer = typeof value === "function" ? value(writer) : value; },
      setAiTriggerData: value => { trigger = value; },
    });
    return null;
  }
  const onAI = event => aiEvents.push(event.detail);
  const onSlash = event => slashEvents.push(event.detail);
  window.addEventListener("ai-task-writer-trigger", onAI);
  window.addEventListener("comment-slash-skill", onSlash);
  const ref = React.createRef();
  try {
    await React.act(async () => {
      view.render(React.createElement(React.Fragment, null,
        React.createElement(Events),
        React.createElement(CommandsList, {
          ref, editor, range, query: "", items: [],
          command: item => item.command({ editor, range, mode, currentProjectId: item.currentProjectId }),
        })));
    });
    await React.act(async () => { await new Promise(resolve => setImmediate(resolve)); });
    const item = view.container.querySelector("li");
    assert.ok(item, "the fetched skill is listed in the comment slash menu");
    await React.act(async () => {
      if (keyboard) ref.current.onKeyDown({ event: { key: "Enter" } });
      else item.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
    });
    return { content, aiEvents, slashEvents, runs, writer: () => writer, trigger: () => trigger };
  } finally {
    window.removeEventListener("ai-task-writer-trigger", onAI);
    window.removeEventListener("comment-slash-skill", onSlash);
    view.close();
  }
}

test("flag on sends the full comment skill prompt to the sidebar and never triggers the inline writer", async () => {
  for (const mode of ["create-comment", "read-edit-comments"]) for (const keyboard of [false, true]) {
    const result = await pickSkill({ flag: true, mode, keyboard });
    assert.equal(result.content, "Before  after", "the slash range is removed and the draft stays in the editor");
    assert.deepEqual(result.aiEvents, [], "no inline Write with AI event fires");
    assert.equal(result.slashEvents.length, 1);
    assert.equal(result.slashEvents[0].targetId, "comment-editor");
    assert.equal(result.slashEvents[0].skill.body, "Read the ticket carefully.");
    assert.equal(result.writer(), false);
    assert.equal(result.trigger(), undefined);
    assert.equal(result.runs.length, 1);
    assert.equal(result.runs[0].taskId, 123);
    assert.equal(result.runs[0].text, "");
    assert.match(result.runs[0].prompt, /Skill: Deeper review/);
    assert.match(result.runs[0].prompt, /Read the ticket carefully\./);
    assert.match(result.runs[0].prompt, /HTPR-7612: Slash skills send comment context/);
    assert.match(result.runs[0].prompt, /Ticket body/);
    assert.match(result.runs[0].prompt, /Comment draft:\nBefore  after/);
  }
});

test("flag off preserves the legacy slash skill flow and draft behaviour", async () => {
  for (const mode of ["create-comment", "read-edit-comments"]) for (const keyboard of [false, true]) {
    const result = await pickSkill({ flag: false, mode, keyboard });
    assert.equal(result.content, "Before  after", "the slash range is still removed and the draft stays in the editor");
    assert.deepEqual(result.slashEvents, [], "the new sidebar event is not used");
    assert.deepEqual(result.aiEvents, [{ targetId: "comment-editor", prompt: "/deeper " }]);
    assert.equal(result.writer(), false);
    assert.deepEqual(result.runs, [{ taskId: 123, prompt: "/deeper ", text: "Before  after" }]);
  }
});
