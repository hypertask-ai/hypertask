const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const inbox = fs.readFileSync(path.join(root, "src/app/inbox/Inbox.tsx"), "utf8");
const container = inbox.slice(inbox.indexOf("const SplitTitlesContainer"));

const { inboxSplitBarSurface } = loadModule("src/lib/inboxSplitTabs.ts");
const barSurface = (overrides) =>
  inboxSplitBarSurface({ isInboxZero: false, contentGap: false, listScrolled: false, ...overrides });

test("the split bar pins to the top with an opaque page background", () => {
  assert.match(container, /`inbox-text-left sticky top-0 z-sticky \$\{inboxSplitBarSurface\(\{ isInboxZero, contentGap, listScrolled \}\)\}/);
  assert.equal(barSurface({ contentGap: true }), "bg-taskDetailPage");
  assert.equal(barSurface({ contentGap: false }), "bg-containerBackground");
});

test("the thin line shows only once the list is scrolled", () => {
  assert.doesNotMatch(barSurface({ listScrolled: false }), /shadow-/);
  assert.match(barSurface({ listScrolled: true }), /shadow-\[0_1px_0_0_var\(--border-light-gray-thin\)\]/);
  assert.match(container, /target\.contains\(bar\) \|\| target\.matches\('\[data-testid="inbox-list"\]'\)/);
  assert.match(container, /document\.addEventListener\("scroll", onScroll, \{ capture: true, passive: true \}\)/);
  assert.match(container, /document\.removeEventListener\("scroll", onScroll, \{ capture: true \}\)/);
});
