const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('the inbox tab bar follows the phone signal, not a container width', () => {
  const inbox = read('src/app/inbox/Inbox.tsx');
  assert.match(inbox, /narrowLayout=\{true\}/, 'the tab bar always uses the narrow layout');
  assert.match(inbox, /hidden=\{isMbl\}/, 'a phone still uses the dock, never the top bar');

  const tabBar = inbox.slice(inbox.indexOf('const SplitTitlesContainer'));
  assert.match(tabBar, /hidden \? "hidden" : narrowLayout \? "flex" : "hidden @md:flex"/,
    'the tabs show at the top at any column width');
  assert.match(tabBar, /\$\{narrowLayout \? "gap-\[9px\]" : "@md:gap-\[9px\]"\}/,
    'the tab gap holds at any width');
});

test('the duplicate bottom tab bar never renders', () => {
  const inbox = read('src/app/inbox/Inbox.tsx');
  assert.doesNotMatch(inbox, /inbox_footer/, 'no second tab bar renders under the list');
});

test('narrow rows drop their tags before the title, and never shrink a chip into letters', () => {
  const title = read('src/components/Common/TaskRowComponents/TaskTitle.tsx');
  assert.equal(title.match(/const narrowRow = !isPhone;/g).length, 2,
    'tags and the inline due date hide on narrow rows only, never on a phone');
  assert.match(title, /narrowRow && "hidden @min-\[700px\]:flex"/,
    'tags drop once the row is under 700px');
  assert.match(title, /'shrink-0 max-w-\[120px\] overflow-hidden whitespace-nowrap'/,
    'a visible chip keeps its width instead of clipping to one letter');

  const row = read('src/components/notifications/NotificationRow.tsx');
  assert.match(row, /const narrowInboxTabs = !isPhone;/, 'a phone row never becomes the container');
  assert.match(row, /\$\{narrowInboxTabs \? "@container" : ""\}/, 'the row is its own container above phone width');
});

test('narrow rows also drop the inline due-date chip so the title keeps its room', () => {
  const title = read('src/components/Common/TaskRowComponents/TaskTitle.tsx');
  assert.match(title, /narrowRow && 'hidden @min-\[700px\]:inline-flex'/,
    'the inline due date hides under 700px of row width');
  const inlineDueDate = title.slice(title.indexOf('const TitleContainer'));
  assert.match(inlineDueDate, /!hideDueDate && task\?\.dueDate && \(/,
    'the inline due date stays for every other width');
});
