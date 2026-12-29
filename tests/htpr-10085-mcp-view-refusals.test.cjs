const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule: load } = require('./helpers/loadModule.cjs');
const refusal = load('src/lib/api/refusal.ts', { '@/lib/planLimits': { isPlanLimitReachedError: () => false } });
const stubs = {
  '@/lib/api/refusalError': refusal,
  '@/lib/prisma': { default: { view: { findUnique: async () => null } } },
  '@/lib/realtime/server': {},
  '@/models/Views/model': {},
  '@/utils/helperFunctions/Views/ViewsHelperFunctions': {},
  '@/lib/mcp/tasks/services': {},
  '@/utils/controllers/projects/getAllIncludes': {},
  '@/utils/controllers/projects/views/viewsHelperAPIfunctions': {},
  '@/utils/controllers/projects/views/boardFilterWriteLock': {},
};
const settings = load('src/lib/mcp/views/nativeBoardSettings.ts', stubs);
const views = load('src/lib/mcp/views/services.ts', stubs);
const { viewMutationRefusal } = load('src/lib/mcp/views/viewRefusal.ts', stubs);

async function check(run, message, reason) {
  let caught;
  await assert.rejects(async () => run(), error => { caught = error; return true; });
  assert.equal(caught.message, message);
  assert.deepEqual(refusal.refusalOf(caught), { status: 400, reason, message, forwarded: true });
  assert.equal(viewMutationRefusal(caught).status, 400);
  const response = refusal.refusalResponse(refusal.refusalOf(caught));
  assert.equal(response.status, 400);
  const { type, title, status, detail, instance, ...legacy } = await response.json();
  assert.deepEqual(legacy, { success: false, error: message, code: reason });
}

test('native view settings expose typed refusals without changing messages', async () => {
  await check(() => settings.normalizeNativeBoardFilters(null), 'board_filters must be an object', 'invalid_field');
  await check(() => settings.canonicalBoardColumns(15, null), 'visible_section_ids must be an array', 'invalid_field');
  assert.deepEqual(settings.normalizeNativeBoardFilters({ matchFilters: 'ANY', addedFilters: [] }), { matchFilters: 'ANY', addedFilters: [] });
});

test('missing view mutations retain their legacy HTTP status', async () => {
  for (const run of [
    () => views.updateView({ viewId: 'missing', userId: 985 }),
    () => views.applyView({ viewId: 'missing', userId: 985 }),
    () => views.deleteView('missing', 985),
  ]) await check(run, 'View does not exist', 'not_found');
  assert.equal(refusal.refusalOf(new Error('database unavailable')), null);
});
