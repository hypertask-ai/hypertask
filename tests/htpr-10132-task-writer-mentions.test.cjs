const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

function loadTypeScriptModule(filePath, localRequire = require) {
  const source = fs.readFileSync(filePath, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: filePath,
  }).outputText;
  const loaded = { exports: {} };
  new Function("module", "exports", "require", javascript)(
    loaded,
    loaded.exports,
    localRequire
  );
  return loaded.exports;
}

const htmlEscape = loadTypeScriptModule(path.join(root, "src/utils/htmlEscape.ts"));

const mentions = loadTypeScriptModule(
  path.join(root, "src/lib/ai/taskWriterMentions.ts"),
  (specifier) => {
    if (specifier === "@/utils/htmlEscape") return htmlEscape;
    throw new Error(`unexpected runtime import ${specifier}`);
  }
);

const {
  composeTaskMentionKey,
  detectMentionQuery,
  extractTaskWriterMentions,
  filterComposeMentionItems,
  insertMentionText,
  mentionSpanHtml,
  restoreTaskWriterMentions,
  stripTaskWriterMentionTokens,
  toComposeTaskMention,
} = mentions;

const person = { kind: "person", userId: 7, displayName: "Valentin Ye" };
const agent = { kind: "agent", agentId: "agent-1", displayName: "Scout" };

test("a typed @ and its query are found at the start, after a space and after a bracket", () => {
  assert.deepEqual(detectMentionQuery("@va", 3), { tokenStart: 0, query: "va" });
  assert.deepEqual(detectMentionQuery("hello @va", 9), { tokenStart: 6, query: "va" });
  assert.deepEqual(detectMentionQuery("hi (@Va", 7), { tokenStart: 4, query: "Va" });
  assert.deepEqual(detectMentionQuery("@", 1), { tokenStart: 0, query: "" });
  assert.deepEqual(detectMentionQuery("@Valentin Ye", 12), { tokenStart: 0, query: "Valentin Ye" });
});

test("an @ that does not start a mention name opens nothing", () => {
  assert.equal(detectMentionQuery("mail me at a@b", 14), null);
  assert.equal(detectMentionQuery("@ two", 5), null);
  assert.equal(detectMentionQuery("@va\nmore", 8), null);
  assert.equal(detectMentionQuery(`@${"a".repeat(49)}`, 50), null);
  assert.deepEqual(detectMentionQuery(`@${"a".repeat(48)}`, 49), { tokenStart: 0, query: "a".repeat(48) });
});

test("a long multi-word query is measured against the caret, not the whole note", () => {
  const value = "@Valentin Ye said something long after the caret";
  assert.deepEqual(detectMentionQuery(value, 8), { tokenStart: 0, query: "Valenti" });
});

test("inserting a pick replaces the typed query and puts the caret after the trailing space", () => {
  assert.deepEqual(insertMentionText("hi @va", 3, 6, "Valentin Ye"), {
    nextValue: "hi @Valentin Ye ",
    nextCaret: 16,
  });
  assert.deepEqual(insertMentionText("hi @", 3, 4, "Scout"), {
    nextValue: "hi @Scout ",
    nextCaret: 10,
  });
});

test("person and agent mentions produce distinct canonical Hypertask spans", () => {
  assert.equal(
    mentionSpanHtml(person),
    '<span data-type="mention" class="mention" data-id="Valentin Ye" data-label="name-7" uniqueindex="" projectid="">Valentin Ye</span>'
  );
  assert.equal(
    mentionSpanHtml(agent),
    '<span data-type="mention" class="mention" data-id="Scout" data-label="agent-agent-1" uniqueindex="" projectid="">Scout</span>'
  );
  assert.equal(composeTaskMentionKey(person), "person:7");
  assert.equal(composeTaskMentionKey(agent), "agent:agent-1");
});

test("a display name never breaks the span attributes", () => {
  const span = mentionSpanHtml({ kind: "person", userId: 9, displayName: `A&B <"C">` });
  assert.equal(
    span,
    '<span data-type="mention" class="mention" data-id="A&amp;B &lt;&quot;C&quot;&gt;" data-label="name-9" uniqueindex="" projectid="">A&amp;B &lt;&quot;C&quot;&gt;</span>'
  );
  assert.equal(span.match(/data-id="[^"]*"/)[0], 'data-id="A&amp;B &lt;&quot;C&quot;&gt;"');
});

const boardRows = [
  { name: "People", type: "peopleHeading", count: 3 },
  { id: 332, name: "HyperAI", type: "name" },
  { id: 7, name: "Valentin Ye", type: "name" },
  { name: "Models", type: "modelHeading", count: 1 },
  { id: "gpt-6-luna", name: "GPT-6 Luna", type: "name" },
  { name: "Agents", type: "agentHeading", count: 1 },
  { id: "agent-1", name: "Scout", type: "agent" },
  { name: "Tasks", type: "taskHeading", count: 1 },
  { id: 55, name: "Fix login", type: "task", ticketNumber: "QASA-55", index: 3, project_id: 7 },
  { name: "Boards", type: "projectHeading", count: 1 },
  { id: 7, name: "QA Sandbox", type: "project", identifier: "QASA" },
];

test("the picker keeps board people and agents and drops models, HyperAI, tasks and boards", () => {
  assert.deepEqual(filterComposeMentionItems(boardRows, 332), [
    { name: "People", type: "peopleHeading", count: 1 },
    { id: 7, name: "Valentin Ye", type: "name" },
    { name: "Agents", type: "agentHeading", count: 1 },
    { id: "agent-1", name: "Scout", type: "agent" },
  ]);
});

test("a group heading appears only when its group has rows left", () => {
  const peopleOnly = filterComposeMentionItems([
    { name: "Agents", type: "agentHeading", count: 0 },
    { name: "People", type: "peopleHeading", count: 1 },
    { id: 7, name: "Valentin Ye", type: "name" },
  ], 332);
  assert.deepEqual(peopleOnly, [
    { name: "People", type: "peopleHeading", count: 1 },
    { id: 7, name: "Valentin Ye", type: "name" },
  ]);
  assert.deepEqual(filterComposeMentionItems([{ id: 332, name: "HyperAI", type: "name" }], 332), []);
  assert.deepEqual(filterComposeMentionItems([], 332), []);
});

test("a picked row maps to a person or an agent and never to a model", () => {
  assert.deepEqual(toComposeTaskMention({ id: 7, name: " Valentin Ye ", type: "name" }), {
    kind: "person",
    userId: 7,
    displayName: "Valentin Ye",
  });
  assert.deepEqual(toComposeTaskMention({ id: "agent-1", name: "Scout", type: "agent" }), {
    kind: "agent",
    agentId: "agent-1",
    displayName: "Scout",
  });
  assert.equal(toComposeTaskMention({ id: "gpt-6-luna", name: "GPT-6 Luna", type: "name" }), null);
  assert.equal(toComposeTaskMention({ id: 55, name: "Fix login", type: "task", ticketNumber: "QASA-55", index: 3, project_id: 7 }), null);
  assert.equal(toComposeTaskMention({ name: "People", type: "peopleHeading", count: 1 }), null);
  assert.equal(toComposeTaskMention({ id: 7, name: "   ", type: "name" }), null);
});

test("notes carry one token per mentioned person, longest name first, repeats folded", () => {
  const extraction = extractTaskWriterMentions(
    "Fix login: ask @Valentin Ye and @Scout, then @Valentin Ye again.",
    [person, agent, person]
  );
  assert.equal(
    extraction.text,
    "Fix login: ask [[HT_MENTION_1]] and [[HT_MENTION_2]], then [[HT_MENTION_1]] again."
  );
  assert.deepEqual(extraction.tokens.map((item) => [item.token, item.mention.kind]), [
    ["[[HT_MENTION_1]]", "person"],
    ["[[HT_MENTION_2]]", "agent"],
  ]);
  assert.deepEqual(extraction.activeMentions, [person, agent]);
  assert.match(extraction.legend, /\[\[HT_MENTION_1\]\] = @Valentin Ye \(person\)/);
  assert.match(extraction.legend, /\[\[HT_MENTION_2\]\] = @Scout \(agent\)/);
  assert.match(extraction.legend, /Never put a token in the <h1 id="ai-generated-task-title"> title/);
});

test("names match case-insensitively and a partial name match is left alone", () => {
  const extraction = extractTaskWriterMentions("ping @valentin ye and @Valentin Yeung", [person]);
  assert.equal(extraction.text, "ping [[HT_MENTION_1]] and @Valentin Yeung");
});

test("tokens already in the note are reserved so a new mention cannot collide", () => {
  const extraction = extractTaskWriterMentions("keep [[HT_MENTION_1]] and ask @Scout", [agent]);
  assert.equal(extraction.text, "keep [[HT_MENTION_1]] and ask [[HT_MENTION_2]]");
  assert.deepEqual(extraction.tokens.map((item) => item.token), ["[[HT_MENTION_2]]"]);
});

test("a picked mention the note does not use keeps no token and adds no legend", () => {
  const extraction = extractTaskWriterMentions("plain note", [person]);
  assert.equal(extraction.text, "plain note");
  assert.deepEqual(extraction.tokens, []);
  assert.deepEqual(extraction.activeMentions, []);
  assert.equal(extraction.legend, "");
});

test("restoring puts real spans back, every time the writer repeats a token", () => {
  const extraction = extractTaskWriterMentions("ask @Valentin Ye and @Scout", [person, agent]);
  const html = '<h1 id="ai-generated-task-title">Ping [[HT_MENTION_1]]</h1><p>Loop in [[HT_MENTION_1]] with [[HT_MENTION_2]].</p>';
  const restored = restoreTaskWriterMentions(html, extraction.tokens);
  assert.equal(restored, `<h1 id="ai-generated-task-title">Ping ${mentionSpanHtml(person)}</h1><p>Loop in ${mentionSpanHtml(person)} with ${mentionSpanHtml(agent)}.</p>`);
});

test("a writer that writes @Name instead of the token still yields a mention span", () => {
  const extraction = extractTaskWriterMentions("ask @Valentin Ye", [person]);
  const restored = restoreTaskWriterMentions("<p>Ask @Valentin Ye to review.</p>", extraction.tokens);
  assert.equal(restored, `<p>Ask ${mentionSpanHtml(person)} to review.</p>`);
});

test("restoring never nests a mention or edits a mention attribute", () => {
  const extraction = extractTaskWriterMentions("ask @Valentin Ye", [person]);
  const existing = mentionSpanHtml(person);
  const restored = restoreTaskWriterMentions(`<p>${existing} and @Valentin Ye</p>`, extraction.tokens);
  assert.equal(restored, `<p>${existing} and ${mentionSpanHtml(person)}</p>`);
  assert.equal(restored.match(/data-type="mention"/g).length, 2);
  assert.doesNotMatch(restored, /data-type="mention"[^>]*>\s*<span/);
  assert.equal(restored.match(/data-label="name-7"/g).length, 2);
});

test("a token the writer invents never reaches the description", () => {
  const extraction = extractTaskWriterMentions("ask @Scout", [agent]);
  const restored = restoreTaskWriterMentions("<p>Ask [[HT_MENTION_1]] and [[HT_MENTION_9]].</p>", extraction.tokens);
  assert.equal(restored, `<p>Ask ${mentionSpanHtml(agent)} and .</p>`);
  assert.doesNotMatch(restored, /\[\[HT_MENTION_/);
});

test("no tokens means the written html is returned untouched", () => {
  assert.equal(restoreTaskWriterMentions("<p>plain</p>", []), "<p>plain</p>");
  assert.equal(restoreTaskWriterMentions("", [person].map(() => ({ token: "[[HT_MENTION_1]]", mention: person, html: "" }))), "");
});

test("titles never show a raw token", () => {
  const extraction = extractTaskWriterMentions("ask @Valentin Ye and @Scout", [person, agent]);
  assert.equal(stripTaskWriterMentionTokens("Ask [[HT_MENTION_1]] about [[HT_MENTION_2]]", extraction.tokens), "Ask @Valentin Ye about @Scout");
  assert.equal(stripTaskWriterMentionTokens("@[[HT_MENTION_2]] review", extraction.tokens), "@Scout review");
  assert.equal(stripTaskWriterMentionTokens("Ship [[HT_MENTION_4]] now", extraction.tokens), "Ship now");
  assert.equal(stripTaskWriterMentionTokens("Plain title", extraction.tokens), "Plain title");
});

test("the flag definition carries this ticket's release contract", () => {
  const definition = loadTypeScriptModule(
    path.join(root, "src/lib/flags/definitions/htpr-10132-task-writer-mentions.ts")
  );
  assert.equal(definition.HTPR_10132_TASK_WRITER_MENTIONS_FLAG, "htpr-10132-task-writer-mentions");
  assert.deepEqual(
    {
      key: definition.default.key,
      kind: definition.default.kind,
      defaultMode: definition.default.defaultMode,
      shippedOn: definition.default.shippedOn,
      risk: definition.default.releaseRisk.risk,
    },
    {
      key: "htpr-10132-task-writer-mentions",
      kind: "feature",
      defaultMode: "OWNER_AND_QA",
      shippedOn: "2026-12-07",
      risk: "small",
    }
  );
  assert.match(definition.default.releaseRisk.reason, /Off keeps current Ctrl\+J behavior\./);
});

test("the writer gates the picker and its mentions argument on the ticket flag", () => {
  const writer = fs.readFileSync(path.join(root, "src/components/Modals/commands/HTC/ComposeTaskWriter.tsx"), "utf8");
  assert.match(writer, /const mentionsEnabled = useFlag\(HTPR_10132_TASK_WRITER_MENTIONS_FLAG\);/);
  assert.match(writer, /\{mentionsEnabled && mentionMenu\.menu\}/);
  assert.match(writer, /if \(mentionsEnabled\) mentionMenu\.onInput\(event\.target\.value, caretAt\);/);
  assert.match(writer, /\.\.\.\(mentionsEnabled \? \{ mentions: pickedMentions \} : \{\}\),/);
});
