const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createJiti } = require('jiti');

const root = path.resolve(__dirname, '..');
const flag = 'htpr-7307-ctrlj-footer-clickable';
const { withPalette } = require('./helpers/compose-task-palette-fixture.cjs');
const config = { tab: 'compose', boards: [
  { id: 7, title: 'QA Sandbox', uniqueIdentifier: 'QASA' },
  { id: 8, title: 'Product', uniqueIdentifier: 'PROD' },
] };
const writer = () => document.querySelector('[data-compose-task-writer]');
const footer = () => [...writer().children].find((node) => node.classList.contains('border-t'));
const enable = async ({ flags, rerender }) => { flags[flag] = true; await rerender(); };

test('flag registers a default-Everyone low-risk feature', () => {
  const jiti = createJiti(__filename, { fsCache: false });
  const definition = jiti(path.join(root, `src/lib/flags/definitions/${flag}.ts`));
  assert.equal(definition.HTPR_7307_CTRLJ_FOOTER_CLICKABLE_FLAG, flag);
  assert.equal(definition.default.key, flag);
  assert.equal(definition.default.kind, 'feature');
  assert.equal(definition.default.defaultMode, 'EVERYONE');
  assert.equal(definition.default.releaseRisk.risk, 'small');
  assert.ok(definition.default.releaseRisk.reason);
  assert.equal(definition.default.releaseRisk.highRisk, undefined);
});

test('the phone sheet still has no footer', async (t) => {
  await withPalette(t, { ...config, mobile: true }, async (ui) => {
    const original = writer().outerHTML;
    await enable(ui);
    assert.equal(footer(), undefined);
    assert.equal(writer().outerHTML, original);
  });
});
