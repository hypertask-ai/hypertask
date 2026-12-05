const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("page search preserves hybrid ranking and falls back to BM25", async (t) => {
  const calls = [];
  let hybridFails = false;
  const row = { id: 42, title: "Page", projectId: 1 };
  const { searchPagesInTurbopuffer } = loadModule(
    "src/utils/controllers/turbopuffer/pageSearch.ts",
    {
      "@/lib/flags": { isFeatureEnabled: async () => true },
      "@/lib/turbopuffer": {
        default: { namespace: () => ({ query: async (request) => {
          calls.push(request);
          if (request.queries) {
            if (hybridFails) throw new Error("hybrid unavailable");
            return { results: [{ rows: [row, { ...row, id: 43 }] }] };
          }
          return { rows: [row] };
        } }) },
        turbopufferNamespaces: { page: { name: "pages-v2" } },
      },
      "@/utils/controllers/turbopuffer/turbopufferHelper": {
        buildProjectFilter: (ids) => ids.length ? ["projectId", "In", ids] : null,
        embedQueryForSearch: async () => [0.5],
        getMultiQueryRows: (response) => response.results[0].rows,
      },
    },
  );
  const params = { searchQuery: "  guide  ", projectIds: [1], userId: 6, topK: 1 };
  assert.deepEqual(await searchPagesInTurbopuffer(params), [{ ...row, id: "42" }]);
  assert.deepEqual(calls[0].rerank_by, ["RRF"]);
  assert.deepEqual(calls[0].queries[0].rank_by, ["vector", "ANN", [0.5]]);
  const bm25 = calls[0].queries[1];
  assert.deepEqual(bm25, {
    rank_by: ["Sum", [
      ["Product", [4, ["title", "BM25", "guide", { last_as_prefix: true }]]],
      ["searchText", "BM25", "guide", { last_as_prefix: true }],
    ]],
    top_k: 1,
    filters: ["projectId", "In", [1]],
    include_attributes: ["title", "contentText", "projectId", "projectTitle", "updatedAt"],
  });
  hybridFails = true;
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await searchPagesInTurbopuffer(params), [{ ...row, id: "42" }]);
  assert.deepEqual(calls[2], bm25);
  assert.deepEqual(await searchPagesInTurbopuffer({ ...params, searchQuery: " " }), []);
  assert.equal(calls.length, 3);
});
