const { assert, test, withPalette } = require('./helpers/compose-task-palette-fixture.cjs');

const boards = [
  { id: 7, title: 'QA Sandbox', uniqueIdentifier: 'QASA' },
  { id: 8, title: 'Product', uniqueIdentifier: 'PROD' },
];
const tabList = () => document.querySelector('[aria-label="Commands mode"]');
const floatingWrapper = () => tabList().parentElement;

test('HTPR-8931 Ctrl+J puts the tab row inside the panel above the composer', async (t) => {
  await withPalette(t, { tab: 'compose', boards, url: '/my-tasks', previousBoard: 'project-7' }, async ({ rerender }) => {
    await rerender();
    const writer = document.querySelector('[data-compose-task-writer]');
    assert.ok(tabList(), 'tab row renders');
    assert.ok(writer.parentElement.contains(tabList()), 'tab row sits inside the panel body');
    assert.equal(document.querySelector('[class*="-top-12"]'), null, 'no floating wrapper');
    assert.match(floatingWrapper().className, /border-b/, 'divider under the tab row');
    assert.ok(floatingWrapper().compareDocumentPosition(writer) & 4, 'tab row comes before the composer');
    const labels = [...tabList().querySelectorAll('[role="tab"]')].map((node) => node.textContent);
    assert.equal(labels.length, 2);
    assert.ok(labels[0].startsWith('Search') && labels[1].startsWith('New Task'));
    assert.match(writer.querySelector('textarea').closest('div.bg-ai-tiptap').className, /rounded-\[4px\]/);
  });
});

test('HTPR-8931 Ctrl+K puts the tab row inside the panel above the search input', async (t) => {
  await withPalette(t, { tab: 'search', boards, url: '/my-tasks', previousBoard: 'project-7' }, async ({ rerender, clickTab }) => {
    await rerender();
    const search = document.querySelector('#htc-search');
    assert.ok(search, 'search input renders');
    assert.ok(tabList(), 'tab row renders');
    assert.equal(document.querySelector('[class*="-top-12"]'), null, 'no floating wrapper');
    assert.ok(tabList().compareDocumentPosition(search) & 4, 'tab row sits above the search input');
    const searchRow = floatingWrapper();
    assert.equal(searchRow.parentElement.firstElementChild, searchRow, 'tab row is the first row of the panel in Search');
    await clickTab('New Task');
    assert.ok(document.querySelector('[data-compose-task-writer]'), 'tabs still switch to New Task');
    assert.equal(floatingWrapper().parentElement.firstElementChild, floatingWrapper(), 'tab row is the first row of the panel in New Task');
    assert.equal(floatingWrapper(), searchRow, 'tab row keeps the same node across modes');
    assert.equal(document.querySelector('[class*="-top-12"]'), null);
  });
});
