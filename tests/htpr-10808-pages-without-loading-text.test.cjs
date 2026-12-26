require("./helpers/register-server-only.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const React = require("react");
const { renderToPipeableStream } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const LongPage = () => React.createElement("main", null,
  Array.from({ length: 400 }, (_, row) => React.createElement("p", { key: row }, `Row ${row} of a page that is longer than one streaming chunk`)));
const recentTasks = { default: async () => ({ All: [], tabs: [] }) };
const content = { default: LongPage };
const shared = {
  "next/headers": { cookies: async () => ({ get: () => ({ value: JSON.stringify({ id: 985 }) }) }), headers: async () => new Headers() },
  "next/navigation": { redirect: (to) => { throw new Error(`sent to ${to}`); } },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
  "@/lib/prisma": { default: { userSetting: { findUnique: async () => null } } },
  "@/utils/controllers/tasks/recentTasks": recentTasks,
  "@/utils/controllers/tasks/myTasks": { default: async () => ({ sections: [], tabs: [], boards: [] }) },
  "@/utils/controllers/tasks/myTasksViews": { getMyTasksViews: async () => [] },
};
const pages = {
  "my-tasks": { "./MyTasks": content },
  search: { "./SearchComp": content, "./startServerSearch": { startServerSearch: async () => null } },
  "all-tasks": { "./AllTasks": content },
  scheduled: { ".": content },
};

const serverHtml = (element) => new Promise((resolve, reject) => {
  const output = new PassThrough();
  let html = "";
  output.on("data", (chunk) => { html += chunk; });
  output.on("end", () => resolve(html));
  const { pipe } = renderToPipeableStream(element, { onShellReady: () => pipe(output), onError: reject });
});

for (const [name, stubs] of Object.entries(pages)) {
  test(`a reload of /${name} shows the page itself, without a loading text in front of it`, async () => {
    const Page = loadModule(`src/app/${name}/page.tsx`, { ...shared, ...stubs }).default;
    const html = await serverHtml(await Page({ searchParams: Promise.resolve({}) }));
    assert.match(html, /Row 399/);
    assert.doesNotMatch(html, /Loading\.\.\./);
    assert.doesNotMatch(html, /<div hidden/);
  });
}
