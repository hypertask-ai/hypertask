const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule: load } = require('./helpers/loadModule.cjs');
const baseline = require('../eslint-local-rules/caller-refusals-baseline.json');
const refusal = load('src/lib/api/refusal.ts', {
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
});

test('caller-refusal baseline is entirely zero, including the three proven sites', () => {
  assert.equal(Object.values(baseline).reduce((sum, count) => sum + count, 0), 0);
  assert.ok(Object.values(baseline).every(count => count === 0));
  for (const file of ['operations/tasks/attachments/operation.ts', 'tasks/agentMutationFence.ts', 'tasks/fields/section.ts']) {
    assert.equal(baseline[`src/lib/mcp/${file}`], 0);
  }
});

test('forwarded refusals retain status, code and message while server faults stay separate', async () => {
  const message = 'Label(s) not found in project: missing';
  const error = refusal.forwardedRefusal(403, 'forbidden', message);
  assert.ok(error instanceof refusal.RefusalError);
  assert.equal(error.message, message);
  const response = refusal.refusalResponse(refusal.refusalOf(error));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { success: false, error: message, code: 'forbidden' });
  const serverError = new refusal.ServerError('Created task is missing');
  assert.equal(serverError.message, 'Created task is missing');
  assert.equal(refusal.refusalOf(serverError), null);
  assert.equal(refusal.forwardedRefusal(503, 'unavailable', 'Retry later'), null);
});
