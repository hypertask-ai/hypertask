const { assert, test, withPalette } = require('./helpers/compose-task-palette-fixture.cjs');

const boards = [
  { id: 7, title: 'QA Sandbox', uniqueIdentifier: 'QASA' },
  { id: 8, title: 'Product', uniqueIdentifier: 'PROD' },
];
const tabList = () => document.querySelector('[aria-label="Commands mode"]');

test('HTPR-8943 Ctrl+K keeps the tab row above the search box in both modes', async (t) => {
  await withPalette(t, { tab: 'search', boards, url: '/my-tasks', previousBoard: 'project-7' }, async ({ rerender, clickTab }) => {
    await rerender();
    const search = document.querySelector('#htc-search');
    const tabRow = tabList();
    assert.ok(tabRow.compareDocumentPosition(search) & 4, 'tab row sits above the search input');
    assert.equal(tabRow.parentElement.parentElement.firstElementChild, tabRow.parentElement, 'the tab row is the first row of the panel');
    await clickTab('New Task');
    const writer = document.querySelector('[data-compose-task-writer]');
    assert.ok(tabList().compareDocumentPosition(writer) & 4, 'tab row still sits above the composer');
    await clickTab('Search');
    assert.equal(document.querySelector('#htc-search'), search, 'search input is the same node');
    assert.equal(tabList(), tabRow, 'the tab row keeps the same node across modes');
    assert.ok(tabRow.compareDocumentPosition(document.querySelector('#htc-search')) & 4, 'tab row stays above the search input after switching back');
  });
});
