const test = require("node:test");
const assert = require("node:assert/strict");

const { measurePages, validatePageFixtures, createPageReplay } = require("../scripts/rag-eval/pages.cjs");
const { tokenize, loadPageFixtures } = require("../scripts/rag-eval.cjs");

const fixtures = loadPageFixtures();

test("page fixtures are a valid board-15 set with real pages and access probes", () => {
  assert.deepEqual(validatePageFixtures(fixtures.corpus, fixtures.queries), []);
  const pairs = fixtures.queries.pairs.filter((pair) => pair.kind === "paraphrase");
  assert.ok(pairs.length >= 15, `only ${pairs.length} page pairs`);
  assert.ok(fixtures.corpus.pages.some((page) => page.projectId !== 15), "no page outside the board");
});

test("index page search finds pages that literal fallback search misses", async () => {
  const result = await measurePages(fixtures, { tokenize });
  assert.ok(result.modes.index.recall10 >= 0.8, `index recall@10 ${result.modes.index.recall10}`);
  assert.ok(result.modes.index.mrr10 > result.modes.literal.mrr10, `index mrr ${result.modes.index.mrr10} vs literal ${result.modes.literal.mrr10}`);
  assert.ok(result.modes.literal.recall10 < result.modes.index.recall10, "literal search did not lose to the index");
});

test("pages on another board never come back from either search", async () => {
  const result = await measurePages(fixtures, { tokenize });
  assert.equal(result.modes.index.leakedPages, 0);
  assert.equal(result.modes.literal.leakedPages, 0);
});

test("every page search reads the index, and an index with no matches still returns literal matches", async () => {
  const replay = createPageReplay({ corpus: fixtures.corpus, tokenize });
  const pair = fixtures.queries.pairs.find((row) => row.kind === "paraphrase");
  const fallback = await replay.retrieve({ query: pair.query, mode: "literal" });
  assert.equal(replay.trace.length, 1, "the index is read even when it returns nothing");
  const query = pair.query.toLowerCase();
  const byId = new Map(replay.rows.map((row) => [row.id, row]));
  for (const id of fallback) {
    const row = byId.get(String(id));
    assert.ok(row, `page ${id} is not in the fixture corpus`);
    assert.ok(
      row.title.toLowerCase().includes(query) || row.contentText.toLowerCase().includes(query),
      `page ${id} came back without a literal match`
    );
  }
  const found = await replay.retrieve({ query: pair.query, mode: "index" });
  assert.equal(replay.trace.length, 1);
  assert.equal(replay.trace[0].plan.rank_by[0], "Sum");
  assert.deepEqual(
    replay.trace[0].plan.rank_by[1][0][1][1],
    ["title", "BM25", pair.query, { last_as_prefix: true }]
  );
  assert.ok(found.length <= 50);
});
