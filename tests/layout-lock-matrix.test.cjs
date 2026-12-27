const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const matrix = require('jiti')(__filename)('../e2e/smoke/lib/layout-lock-matrix.ts');

const state = { ai: 'open', rail: 'expanded' };
const label = matrix.describeCombo('ticket-short-thread', 950, state);
const anchor = (x, y, width, height, contentHeight) => ({ selector: '#a', box: { x, y, width, height }, ...(contentHeight ? { contentHeight } : {}) });
const sideBySide = {
  'comment-list': anchor(100, 200, 400, 300, true),
  'properties-panel': anchor(520, 200, 240, 300, true),
  'comment-box': anchor(100, 520, 400, 80),
};
const same = () => Object.fromEntries(Object.entries(sideBySide).map(([name, value]) => [name, { ...value.box }]));
const diff = (boxes, flags) => matrix.matrixDifferences(label, 'ticket-short-thread', sideBySide, boxes, flags);

test('unchanged layout and movement within 8px pass', () => {
  assert.equal(label, 'ticket-short-thread @ 950px, AI sidebar open, left sidebar expanded');
  assert.deepEqual(diff(same()), []);
  const boxes = same();
  boxes['comment-box'].y += 8;
  boxes['comment-list'].height += 500;
  assert.deepEqual(diff(boxes), []);
});

test('a part that moves names the page, width, state, part and distance', () => {
  const boxes = same();
  boxes['comment-box'].y += 58;
  boxes['comment-box'].x -= 3;
  assert.deepEqual(diff(boxes), [`${label}: comment-box moved -3,58px`]);
});

test('a panel pushed below its neighbour is reported as wrapped, not just moved', () => {
  const boxes = same();
  boxes['properties-panel'] = { x: 100, y: 520, width: 240, height: 300 };
  boxes['comment-box'].y = 830;
  const failures = diff(boxes);
  assert.ok(failures.includes(`${label}: properties-panel wrapped below comment-list`));
  assert.ok(failures.some(message => message.startsWith(`${label}: properties-panel moved -420,320px`)));
});

test('a part that jumps to another column is reported', () => {
  const boxes = same();
  boxes['properties-panel'].x = 40;
  const failures = diff(boxes);
  assert.ok(failures.some(message => message.includes('properties-panel changed column')));
});

test('a hidden part and a composer above the last comment fail', () => {
  assert.match(diff({ ...same(), 'comment-box': null })[0], /comment-box disappeared/);
  assert.deepEqual(matrix.composerFollowsThread(label, 520, 519, 100), []);
  assert.deepEqual(matrix.composerFollowsThread(label, 520, 520, 100), []);
  assert.match(matrix.composerFollowsThread(label, 520, 700, 100)[0], /composer is no longer the last part of the thread/);
  assert.match(matrix.composerFollowsThread(label, 520, 520.5, 100)[0], /last comment ends at 520.5px/);
});

test('a thread without rendered comments keeps the composer below its description', () => {
  assert.deepEqual(matrix.composerFollowsThread(label, 520, null, 519), []);
  assert.deepEqual(matrix.composerFollowsThread(label, 520, null, 520), []);
  assert.match(matrix.composerFollowsThread(label, 520, null, 700)[0], /description ends at 700px/);
  assert.match(matrix.composerFollowsThread(label, null, 500, 100)[0], /comment composer is missing/);
  assert.match(matrix.composerFollowsThread(label, 520, null, null)[0], /no rendered comment or description/);
});

test('a listed flag change is allowed only when that flag is on', () => {
  const boxes = same();
  boxes['comment-box'].y += 58;
  const url = 'https://app.hypertask.ai/detail/project-15/1';
  const entries = [{ flag: 'htpr-1-demo', ticket: url, page: 'ticket-short-thread', anchors: ['comment-box'], reason: 'asked', approvedIn: url }];
  const run = on => diff(boxes, { entries, registry: ['htpr-1-demo'], flags: { 'htpr-1-demo': on } });
  assert.deepEqual(run(true), []);
  assert.equal(run(false).length, 1);
  assert.deepEqual(matrix.validateMatrixFlagChanges(entries, ['htpr-1-demo'], ['ticket-short-thread']), []);
  assert.ok(matrix.validateMatrixFlagChanges([{ ...entries[0], approvedIn: 'x' }], ['htpr-1-demo'], ['ticket-short-thread']).length);
});

test('a flowY part ignores vertical movement but still checks x, width and the fixed parts', () => {
  const flow = { ...sideBySide, 'comment-list': { ...sideBySide['comment-list'], flowY: true }, 'comment-box': { ...sideBySide['comment-box'], flowY: true } };
  const boxes = same();
  boxes['comment-list'].y -= 900;
  boxes['comment-box'].y += 300;
  assert.deepEqual(matrix.matrixDifferences(label, 'ticket-long-thread', flow, boxes), []);
  boxes['comment-box'].x += 30;
  assert.deepEqual(matrix.matrixDifferences(label, 'ticket-long-thread', flow, boxes), [`${label}: comment-box moved 30,0px`]);
});

test('width-scoped matrix flag changes exempt only matching widths in both diff and settle', () => {
  const expected = { ...sideBySide, 'ai-sidebar': anchor(0, 0, 320, 900) };
  const url = 'https://app.hypertask.ai/detail/project-15/10911';
  const entries = [{ flag: 'htpr-10911-phone-ticket-page', ticket: url, page: 'ticket-short-thread', widths: [390], anchors: ['properties-panel'], reason: 'compact phone fields', approvedIn: url }];
  const enabled = width => ({ entries, registry: ['htpr-10911-phone-ticket-page'], flags: { 'htpr-10911-phone-ticket-page': true }, width });
  const boxes = { ...same(), 'properties-panel': null };
  assert.deepEqual(diff(boxes, enabled(390)), []);
  assert.equal(diff(boxes, enabled(1440)).length, 1);
  assert.deepEqual(matrix.requiredMatrixAnchors('ticket-short-thread', 390, expected), ['comment-list', 'properties-panel', 'comment-box']);
  assert.deepEqual(matrix.requiredMatrixAnchors('ticket-short-thread', 390, expected, enabled(390)), ['comment-list', 'comment-box']);
  assert.deepEqual(matrix.requiredMatrixAnchors('ticket-short-thread', 1440, expected, enabled(1440)), ['comment-list', 'properties-panel', 'comment-box', 'ai-sidebar']);
  assert.deepEqual(matrix.validateMatrixFlagChanges(entries, ['htpr-10911-phone-ticket-page'], ['ticket-short-thread']), []);
  assert.ok(matrix.validateMatrixFlagChanges([{ ...entries[0], widths: [400] }], ['htpr-10911-phone-ticket-page'], ['ticket-short-thread']).length);
});

test('committed matrix flag changes validate against the registry for every page', () => {
  const entries = JSON.parse(fs.readFileSync(path.join(__dirname, '../e2e/smoke/layout-lock-matrix.flag-changes.json'), 'utf8'));
  const committed = JSON.parse(fs.readFileSync(path.join(__dirname, '../e2e/smoke/layout-lock-matrix.baseline.json'), 'utf8'));
  const registry = require('./helpers/flag-files.cjs').definitions().map(({ key }) => key);
  assert.deepEqual(matrix.validateMatrixFlagChanges(entries, registry, Object.keys(committed.pages)), []);
});
