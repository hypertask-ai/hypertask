const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("the sender gets a fixed 180px column whenever the row fill flag is on", () => {
  const row = read("src/components/notifications/NotificationRow.tsx");
  assert.doesNotMatch(row, /NAME_COLUMN/);
  assert.match(row, /inboxRowFill \? 'md:w-\[180px\] md:min-w-\[180px\] md:max-w-\[180px\] md:shrink-0' : 'md:w-\[15%\]/);
});

test("the ticket number gets a fixed 72px slot in every row-fill inbox row", () => {
  const title = read("src/components/Common/TaskRowComponents/TaskTitle.tsx");
  assert.match(title, /const nameColumn = rowFill && Boolean\(notification\);/);
  assert.match(title, /ticketNumber\(isIbxSlctd\), nameColumn && 'md:inline-block md:w-\[72px\] md:shrink-0'\)/);
  const blocked = title.indexOf("BLOCKED ·");
  const ticket = title.indexOf("ticketNumber(isIbxSlctd), nameColumn");
  assert.ok(blocked > 0 && blocked < ticket, "the BLOCKED chip stays before the ticket number");
});
