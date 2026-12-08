const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("user drafts load through the shared JSON client, not axios", async () => {
  const calls = [];
  const drafts = [{ id: 1, taskId: 4, title: "Draft" }];
  const { getUserDrafts } = loadModule("src/hooks/General/useGetUserDrafts.ts", {
    "@/lib/httpClient": {
      postJsonWithResponse: async (url, body) => {
        calls.push([url, body]);
        return { data: drafts, status: 200 };
      },
    },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/firstScreen/inboxDocument": { getInboxDocument: () => null },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/keys": { HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG: "htpr-9937-batch-realtime-zero-dups" },
    axios: { __esModule: true, default: { post: () => assert.fail("drafts must not use axios") } },
  });

  assert.deepEqual(await getUserDrafts(), drafts);
  assert.deepEqual(calls, [["/api/drafts/getUserDrafts", undefined]]);
});
