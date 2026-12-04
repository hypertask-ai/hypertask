const test = require('node:test');
const assert = require('node:assert/strict');

const { withPalette } = require('./helpers/compose-task-palette-fixture.cjs');
const config = { tab: 'compose', boards: [
  { id: 7, title: 'QA Sandbox', uniqueIdentifier: 'QASA' },
  { id: 8, title: 'Product', uniqueIdentifier: 'PROD' },
] };
const writer = () => document.querySelector('[data-compose-task-writer]');
const footer = () => [...writer().children].find((node) => node.classList.contains('border-t'));

test('the phone sheet still has no footer', async (t) => {
  await withPalette(t, { ...config, mobile: true }, async () => {
    const original = writer().outerHTML;
    assert.equal(footer(), undefined);
    assert.equal(writer().outerHTML, original);
  });
});
