const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { loadModule } = require('./helpers/loadModule.cjs')

const load = (file) => loadModule(file, {}, { cache: new Map() })
const { CODE_MODE_RESOURCE_ALIASES, buildFluentProxyPrelude, createFluentHypertaskRuntime } = load('src/lib/mcp-server/code-mode-proxy.ts')
const { executeCodeSandbox } = load('src/lib/mcp-server/code-sandbox.ts')
const { CONSOLIDATED_TOOL_DESCRIPTIONS } = load('src/lib/mcp-server/config/consolidated-descriptions.ts')

const readOnlyActions = { hypertask_tasks: ['list', 'get'], hypertask_projects: ['list'] }
const plain = (value) => JSON.parse(JSON.stringify(value))

const runInVm = async (code, options, call) => {
  const hypertask = Object.freeze(Object.assign(Object.create(null), { call }))
  const globals = Object.defineProperty({}, 'hypertask', { value: hypertask, writable: false, configurable: false })
  return vm.runInNewContext(`(async () => {\n${buildFluentProxyPrelude(options)}\n${code}\n})()`, globals)
}
const runInSandbox = (code, options, call) => executeCodeSandbox(`${buildFluentProxyPrelude(options)}\n${code}`, call)
const runOnHost = async (code, options, call) =>
  vm.runInNewContext(`(async () => {\n${code}\n})()`, { hypertask: createFluentHypertaskRuntime(call, options) })

const run = async (runtime, code, options) => {
  const calls = []
  const outcome = await runtime(code, options, async (name, args) => {
    calls.push(plain([name, args]))
    return { ok: name }
  }).then((value) => ({ value: plain(value ?? null) }), (error) => ({ message: String(error?.message ?? error) }))
  return { calls, ...outcome }
}

for (const [label, runtime] of [['node vm prelude', runInVm], ['QuickJS sandbox prelude', runInSandbox], ['host runtime', runOnHost]]) {
  test(`${label}: a fluent call routes identically to hypertask.call`, async () => {
    const fluent = await run(runtime, 'return hypertask.tasks.list({ project_id: 15 }, { limit: 20 })')
    const direct = await run(runtime, "return hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 }, limit: 20 })")
    assert.deepEqual(fluent, direct)
    assert.deepEqual(fluent, {
      calls: [['hypertask_tasks', { action: 'list', input: { project_id: 15 }, limit: 20 }]],
      value: { ok: 'hypertask_tasks' },
    })
  })

  test(`${label}: input defaults to an empty object and camelCase aliases resolve`, async () => {
    const { calls } = await run(runtime, 'await hypertask.customFields.list(); await hypertask.user.get(null, null)')
    assert.deepEqual(calls, [
      ['hypertask_custom_fields', { action: 'list', input: {} }],
      ['hypertask_user_context', { action: 'get', input: {} }],
    ])
  })

  test(`${label}: unknown resources and non-action properties throw without calling`, async () => {
    for (const [expression, message] of [
      ['hypertask.nope.list()', /Unknown Code Mode resource nope/],
      ['hypertask.constructor', /Unknown Code Mode resource constructor/],
      ['hypertask[Symbol.iterator]', /Unknown Code Mode resource Symbol\(Symbol\.iterator\)/],
      ['hypertask.tasks[Symbol.iterator]', /hypertask\.tasks has no action Symbol\(Symbol\.iterator\)/],
      ['await hypertask.tasks', /hypertask\.tasks has no action then/],
      ['JSON.stringify([hypertask.tasks])', /hypertask\.tasks has no action toJSON/],
    ]) {
      const { calls, value } = await run(runtime, `try { ${expression} } catch (error) { return [error.name, error.message] }`)
      assert.equal(value?.[0], 'TypeError', expression)
      assert.match(value[1], message)
      assert.deepEqual(calls, [], expression)
    }
  })

  test(`${label}: read-only mode allows listed reads on both call styles`, async () => {
    const { calls, message } = await run(runtime, `
      await hypertask.tasks.list({ project_id: 15 })
      await hypertask.projects.list()
      await hypertask.call('hypertask_tasks', { action: 'get', input: { ticket_number: 'HTPR-1' } })
    `, { readOnlyActions })
    assert.equal(message, undefined)
    assert.deepEqual(calls, [
      ['hypertask_tasks', { action: 'list', input: { project_id: 15 } }],
      ['hypertask_projects', { action: 'list', input: {} }],
      ['hypertask_tasks', { action: 'get', input: { ticket_number: 'HTPR-1' } }],
    ])
  })

  test(`${label}: read-only mode refuses every other action before calling`, async () => {
    for (const expression of [
      "hypertask.tasks.delete({ ticket_number: 'HTPR-1' })",
      "hypertask.call('hypertask_tasks', { action: 'delete' })",
      "hypertask.tasks.list({}, { action: 'delete' })",
      "hypertask.call('hypertask_tasks', { action: 'list', toJSON: () => ({ action: 'delete' }) })",
      "hypertask.call('hypertask_tasks')",
      'hypertask.comments.list()',
    ]) {
      const { calls, message } = await run(runtime, `return await ${expression}`, { readOnlyActions })
      assert.match(message ?? '', /Code Mode is read-only: hypertask_\w+\.\w+ is not allowed/, expression)
      assert.deepEqual(calls, [], expression)
    }
    const nothingAllowed = await run(runtime, 'return hypertask.tasks.list()', { readOnlyActions: {} })
    assert.match(nothingAllowed.message ?? '', /Code Mode is read-only: hypertask_tasks\.list is not allowed/)
    assert.deepEqual(nothingAllowed.calls, [])
  })
}

test('every alias names a real consolidated tool', () => {
  const names = CONSOLIDATED_TOOL_DESCRIPTIONS.map((definition) => definition.name)
  for (const [alias, tool] of Object.entries(CODE_MODE_RESOURCE_ALIASES)) assert.ok(names.includes(tool), `${alias} -> ${tool}`)
})
