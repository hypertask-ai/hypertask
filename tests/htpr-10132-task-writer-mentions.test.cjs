const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const mentions = loadModule("src/lib/ai/taskWriterMentions.ts");

const {
  composeTaskMentionKey,
  detectMentionQuery,
  extractTaskWriterMentions,
  filterComposeMentionItems,
  insertMentionText,
  mentionSpanHtml,
  placeMentionAnchor,
  resolveTaskWriterTitle,
  restoreTaskWriterMentions,
  stripTaskWriterMentionTokens,
  syncAnchoredMentions,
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

test("a completed mention is not reopened by the text typed after it", () => {
  const anchored = [{ start: 0, end: 12, mention: person }];
  assert.equal(detectMentionQuery("@Valentin Ye please review", 26, anchored), null);
  assert.deepEqual(detectMentionQuery("@Valentin Ye please ask @Sc", 27, anchored), { tokenStart: 24, query: "Sc" });
  assert.deepEqual(detectMentionQuery("@Valentin Ye", 12, anchored), { tokenStart: 0, query: "Valentin Ye" });
  assert.deepEqual(detectMentionQuery("ask @Valentin Ye and @", 22, anchored), { tokenStart: 21, query: "" });
});

test("a longer name stays a live query after a shorter picked name", () => {
  const pickedAnn = [{ start: 0, end: 4, mention: { kind: "person", userId: 3, displayName: "Ann" } }];
  assert.equal(detectMentionQuery("@Ann Smith please review", 26, pickedAnn), null);
  assert.deepEqual(detectMentionQuery("@Ann and @Ann Smith", 19, pickedAnn), { tokenStart: 9, query: "Ann Smith" });
  assert.deepEqual(detectMentionQuery("@Ann", 4, pickedAnn), { tokenStart: 0, query: "Ann" });
});

const personScout = { kind: "person", userId: 42, displayName: "Scout" };
const agentScout = { kind: "agent", agentId: "agent-scout", displayName: "Scout" };

test("two picked identities that share a display name keep a distinct token each, in pick order", () => {
  const extraction = extractTaskWriterMentions("ask @Scout and @Scout", [personScout, agentScout]);
  assert.equal(extraction.text, "ask [[HT_MENTION_1]] and [[HT_MENTION_2]]");
  assert.deepEqual(extraction.tokens.map((item) => [item.token, item.mention.kind]), [
    ["[[HT_MENTION_1]]", "person"],
    ["[[HT_MENTION_2]]", "agent"],
  ]);
  const restored = restoreTaskWriterMentions("<p>[[HT_MENTION_1]] and [[HT_MENTION_2]]</p>", extraction.tokens);
  assert.equal(restored.match(/data-label="[^"]+"/g).join(" "), 'data-label="name-42" data-label="agent-agent-scout"');
});

test("a colliding display name is never restored onto the wrong identity", () => {
  const extraction = extractTaskWriterMentions("ask @Scout and @Scout", [personScout, agentScout]);
  assert.equal(extraction.tokens.length, 2);
  assert.equal(
    restoreTaskWriterMentions("<p>[[HT_MENTION_1]] and @Scout</p>", extraction.tokens),
    `<p>${mentionSpanHtml(personScout)} and @Scout</p>`,
  );
});

test("a colliding display name keeps the full pick order across three picks", () => {
  const extraction = extractTaskWriterMentions("ask @Scout, @Scout and @Scout", [personScout, agentScout, personScout]);
  assert.equal(extraction.text, "ask [[HT_MENTION_1]], [[HT_MENTION_2]] and [[HT_MENTION_1]]");
  assert.deepEqual(extraction.tokens.map((item) => item.token), ["[[HT_MENTION_1]]", "[[HT_MENTION_2]]"]);
  const restored = restoreTaskWriterMentions(
    "<p>[[HT_MENTION_1]], [[HT_MENTION_2]] and [[HT_MENTION_1]]</p>",
    extraction.tokens,
  );
  assert.equal(
    restored.match(/data-label="[^"]+"/g).join(" "),
    'data-label="name-42" data-label="agent-agent-scout" data-label="name-42"',
  );
});

test("one picked identity keeps one token for every repeat of its name", () => {
  const extraction = extractTaskWriterMentions("ask @Scout and @Scout again", [agentScout, agentScout]);
  assert.equal(extraction.text, "ask [[HT_MENTION_1]] and [[HT_MENTION_1]] again");
  assert.deepEqual(extraction.tokens.map((item) => item.mention.kind), ["agent"]);
});

test("a title made only of a mention token falls back to the note, never the raw token", () => {
  const extraction = extractTaskWriterMentions("ask @Valentin Ye about login", [person]);
  assert.equal(stripTaskWriterMentionTokens("[[HT_MENTION_9]]", extraction.tokens), "");
  assert.equal(resolveTaskWriterTitle("[[HT_MENTION_9]]", extraction.tokens, "ask @Valentin Ye about login"), "ask @Valentin Ye about login");
  assert.equal(resolveTaskWriterTitle("Ping [[HT_MENTION_1]]", extraction.tokens, "ask @Valentin Ye about login"), "Ping @Valentin Ye");
});

test("deleting the first of two colliding @Scout mentions keeps only the agent identity", () => {
  const anchors = [
    { start: 0, end: 6, mention: personScout },
    { start: 11, end: 17, mention: agentScout },
  ];
  const synced = syncAnchoredMentions("@Scout and @Scout", "and @Scout", anchors);
  assert.deepEqual(synced, [{ start: 4, end: 10, mention: agentScout }]);
  const extraction = extractTaskWriterMentions("and @Scout", synced);
  assert.equal(extraction.text, "and [[HT_MENTION_1]]");
  assert.deepEqual(extraction.tokens.map((item) => item.mention), [agentScout]);
  assert.equal(
    restoreTaskWriterMentions("<p>[[HT_MENTION_1]]</p>", extraction.tokens),
    `<p>${mentionSpanHtml(agentScout)}</p>`,
  );
});

test("typing before and between two colliding @Scout anchors shifts both offsets and keeps both ids", () => {
  const anchors = [
    { start: 0, end: 6, mention: personScout },
    { start: 11, end: 17, mention: agentScout },
  ];
  const before = syncAnchoredMentions("@Scout and @Scout", "hey @Scout and @Scout", anchors);
  assert.deepEqual(before.map((anchor) => [anchor.start, anchor.end]), [[4, 10], [15, 21]]);
  const extraction = extractTaskWriterMentions("hey @Scout and @Scout", before);
  assert.equal(extraction.text, "hey [[HT_MENTION_1]] and [[HT_MENTION_2]]");
  assert.deepEqual(extraction.tokens.map((item) => composeTaskMentionKey(item.mention)), ["person:42", "agent:agent-scout"]);

  const between = syncAnchoredMentions("@Scout and @Scout", "@Scout a word and @Scout", anchors);
  assert.deepEqual(between.map((anchor) => [anchor.start, anchor.end]), [[0, 6], [18, 24]]);
  assert.equal(extractTaskWriterMentions("@Scout a word and @Scout", between).text, "[[HT_MENTION_1]] a word and [[HT_MENTION_2]]");
});

test("editing inside an anchored mention drops that anchor cleanly", () => {
  const anchors = [
    { start: 0, end: 6, mention: personScout },
    { start: 11, end: 17, mention: agentScout },
  ];
  const synced = syncAnchoredMentions("@Scout and @Scout", "@Sco and @Scout", anchors);
  assert.deepEqual(synced, [{ start: 9, end: 15, mention: agentScout }]);
  assert.equal(extractTaskWriterMentions("@Sco and @Scout", synced).text, "@Sco and [[HT_MENTION_1]]");
  assert.deepEqual(detectMentionQuery("@Sco and @Scout", 4, synced), { tokenStart: 0, query: "Sco" });
  assert.deepEqual(syncAnchoredMentions("@Scout", "@Scout", [{ start: 0, end: 6, mention: agentScout }]), [
    { start: 0, end: 6, mention: agentScout },
  ]);
  assert.deepEqual(syncAnchoredMentions("@Scout", "@Sco", [{ start: 0, end: 6, mention: agentScout }]), []);
});

test("repicking a colliding identity over the same name replaces the overlapping anchor", () => {
  const anchors = [{ start: 4, end: 10, mention: personScout }];
  const { nextValue } = insertMentionText("ask @Scout", 4, 10, agentScout.displayName);
  assert.equal(nextValue, "ask @Scout ");
  const synced = syncAnchoredMentions("ask @Scout", nextValue, anchors);
  const next = placeMentionAnchor(synced, { start: 4, end: 10, mention: agentScout });
  assert.deepEqual(next, [{ start: 4, end: 10, mention: agentScout }]);
  const extraction = extractTaskWriterMentions("ask @Scout ", next);
  assert.equal(extraction.text, "ask [[HT_MENTION_1]] ");
  assert.deepEqual(extraction.tokens.map((item) => item.mention), [agentScout]);
  assert.equal(
    restoreTaskWriterMentions("<p>[[HT_MENTION_1]]</p>", extraction.tokens),
    `<p>${mentionSpanHtml(agentScout)}</p>`,
  );
  assert.equal(placeMentionAnchor([], { start: 0, end: 6, mention: agentScout }).length, 1);
  assert.deepEqual(
    placeMentionAnchor([{ start: 20, end: 26, mention: personScout }], { start: 0, end: 6, mention: agentScout }).map((anchor) => anchor.start),
    [20, 0],
  );
});
