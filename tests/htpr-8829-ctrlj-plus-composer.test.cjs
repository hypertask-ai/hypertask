const React = require('react');
const { assert, test, withPalette } = require('./helpers/compose-task-palette-fixture.cjs');

const boards = [
  { id: 7, title: 'QA Sandbox', uniqueIdentifier: 'QASA' },
  { id: 8, title: 'Product', uniqueIdentifier: 'PROD' },
];

test('HTPR-8829 Ctrl+J keeps + menu, mic and text Send in the box, pickers below, no shortcut row', async (t) => {
  await withPalette(t, { tab: 'compose', boards, url: '/my-tasks', previousBoard: 'project-7' }, async ({ flags, rerender, input }) => {
    flags['htpr-8260-ctrlj-composer-keys'] = true;
    await rerender();
    const writer = document.querySelector('[data-compose-task-writer]');
    const row = writer.querySelector('[data-compose-plus-row]');
    assert.ok(row, 'the + row renders inside the box');
    assert.ok(row.querySelector('summary[aria-label="Add"]'), 'the + sits in the box');
    const menu = row.querySelector('[role="group"][aria-label="Add"]');
    assert.match(menu.textContent, /Attach file/);
    assert.match(menu.textContent, /Add context/);
    const field = writer.querySelector('textarea');
    row.querySelector('details').open = true;
    await React.act(async () => {
      menu.querySelector('[aria-label="Add context"]').click();
    });
    assert.match(field.value, /@/);
    assert.ok(row.querySelector('[aria-label="Start dictation"]'), 'the mic sits in the box');
    assert.match(row.textContent, /Send/);
    assert.equal(writer.querySelector('[aria-label="Create task"]'), null);
    const below = writer.querySelector('[data-compose-below-row]');
    assert.ok(below?.querySelector('[data-compose-board-chip]'), 'the board picker moves below the box');
    assert.equal([...writer.children].find((child) => child.className.includes('border-t')), undefined, 'no shortcut row');
    assert.match(writer.querySelector('textarea').className, /placeholder:opacity-50/);
  });
});


test('HTPR-8829 New Task tab drops purple and sparkle', async (t) => {
  await withPalette(t, { tab: 'compose', boards, url: '/my-tasks', previousBoard: 'project-7' }, async () => {
    const newTaskTab = () => [...document.querySelectorAll('[aria-label="Commands mode"] [role="tab"]')].find((node) => node.textContent.startsWith('New Task'));
    assert.ok(newTaskTab());
    assert.doesNotMatch(newTaskTab().className, /text-hypertasks-ai-purple/);
    assert.equal(newTaskTab().querySelector('.lucide-sparkles'), null);
  });
});
