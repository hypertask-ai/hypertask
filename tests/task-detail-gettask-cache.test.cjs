const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const root = path.join(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

for (const [route, reader] of [["getTask", "task-read"], ["detailMeta", "detail-meta-read"]]) {
  test(`${route} replies are private to the signed-in user, refused methods included`, async () => {
    const handlers = load(`src/app/api/tasks/${route}/route.ts`, {
      "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985, source: "better-auth" }) },
      [`@/lib/api/task-writes/${reader}`]: { GET: async () => Response.json({ id: 42 }) },
    });
    for (const [method, status] of [["GET", 200], ["PATCH", 405]]) {
      const response = await handlers[method](new Request("https://example.invalid/", { method }));
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("vary"), "Cookie");
    }
  });
}

test("realtime getTask URL includes a cache-bust query", () => {
  const source = read("src/hooks/realtime/useTaskCommentsRealtime.ts");
  assert.match(
    source,
    /\/api\/tasks\/getTask\?project=project-\$\{projectId\}&uniqueIndex=\$\{uniqueIndex\}&_=\$\{Date\.now\(\)\}/
  );
});
