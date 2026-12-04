const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule: load } = require('./helpers/loadModule.cjs')
const refusal = load('src/lib/api/refusal.ts', { '@/lib/planLimits': { isPlanLimitReachedError: () => false } })

for (const [file, name, enabled] of [
  ['dueDate', 'updateTaskDueDate', { hasDueDate: true }],
  ['estimate', 'updateTaskEstimate', { estimateConstant: {} }],
  ['priority', 'updateTaskPriority', { priorityConstant: {} }],
  ['text', 'updateTaskText', { hasTextOrParentUpdate: true }],
]) {
  test(`${file} preserves upstream refusal status and keeps server faults untyped`, async () => {
    for (const status of [400, 403, 409, 500, 503]) for (const code of ['invalid_field', undefined]) {
      const result = { ok: false, status, data: { error: 'Denied', code }, json: async () => ({ error: 'Denied', code }) }
      const update = load(`src/lib/mcp/tasks/fields/${file}.ts`, {
        '@/lib/api/refusal': refusal,
        '@/lib/media/inlineAgentImages.server': {},
        '@/utils/controllers/urls/extractUrlsFromContent': {},
        '@/utils/helperFunctions/sanitizeRichHtml': {},
        '@/lib/tasks/saveLimit': {
          taskSaveBudget: () => ({ run: run => run(), deadline: 123 }),
          fetchTaskSave: async () => result,
        },
      }, { globals: { fetch: async () => result, console: { warn() {} } } })[name]
      await assert.rejects(update({ ...enabled, ctx: {}, requestBody: {}, strictSideEffectFailures: true }, { id: 1 }), error => {
        assert.equal(error.message, file === 'estimate' ? `Estimate update failed: ${status}` : file === 'priority' ? `Priority update failed: ${status}` : 'Denied')
        assert.equal(refusal.refusalOf(error)?.status ?? null, code && status < 500 ? status : null)
        assert.ok(error instanceof Error)
        return true
      })
    }
  })
}

test('query and idempotency errors retain their public identity and messages', () => {
  const { ListQueryParseError } = load('src/lib/mcp/listQuery.ts', { '@/lib/api/refusalError': refusal })
  const query = new ListQueryParseError('filter must be valid JSON')
  assert.equal(query.name, 'ListQueryParseError')
  assert.equal(refusal.refusalOf(query).status, 400)
  const store = load('src/lib/mcp/idempotency/idempotencyStore.ts', {
    '@/lib/api/refusal': refusal, '@/lib/redis': {}, './authorizeReplay': {},
  })
  assert.equal(store.normalizeIdempotencyKey(' retry '), 'retry')
  assert.throws(() => store.normalizeIdempotencyKey('x'.repeat(257)), error => error.message === 'Idempotency-Key must be at most 256 characters' && refusal.refusalOf(error).status === 400)
  const pending = new store.IdempotencyInProgressError('update_task')
  assert.equal(pending.name, 'IdempotencyInProgressError')
  assert.equal(refusal.refusalOf(pending).status, 409)
  assert.equal(pending.message, 'A request with this Idempotency-Key is already in progress for update_task. Retry shortly.')
})
