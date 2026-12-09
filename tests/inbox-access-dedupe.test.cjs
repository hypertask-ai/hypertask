const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { QueryClient } = require("@tanstack/react-query");


const root = path.join(__dirname, "..");
const jiti = require("jiti")(__filename, {
  alias: { "@": path.join(root, "src") },
  interopDefault: true,
  jsx: true,
  cache: false,
});

const { fetchInboxAccessibleProjectIds, inboxAccessQueryKey } = jiti(
  path.join(root, "src/hooks/Inbox/useGetNotifications.ts"),
);

test("HTPR-6063: concurrent access calls collapse into one fetch, a later call after settle fetches again", async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async (url) => {
    if (!url.includes("/api/notifications/access")) {
      return originalFetch(url);
    }
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return Response.json({ accountId: 6, projectIds: [1, 2, 3] });
  };

  try {
    const queryClient = new QueryClient();

    const [a, b, c] = await Promise.all([
      fetchInboxAccessibleProjectIds(queryClient, 6),
      fetchInboxAccessibleProjectIds(queryClient, 6),
      fetchInboxAccessibleProjectIds(queryClient, 6),
    ]);
    assert.equal(calls, 1, "3 concurrent callers must collapse into 1 fetch");
    assert.deepEqual(a, { accountId: 6, projectIds: [1, 2, 3] });
    assert.deepEqual(b, a);
    assert.deepEqual(c, a);

    await fetchInboxAccessibleProjectIds(queryClient, 6);
    assert.equal(
      calls,
      2,
      "a call after the prior one settled must hit the server again - staleTime:0, not a time cache",
    );

    queryClient.clear();
  } finally {
    global.fetch = originalFetch;
  }
});

test("HTPR-6063: the access query key is scoped by userId, not shared across accounts", () => {
  assert.notDeepEqual(inboxAccessQueryKey(6), inboxAccessQueryKey(7));
});
