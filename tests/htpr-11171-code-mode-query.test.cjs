const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { CONSOLIDATED_TOOL_DESCRIPTIONS } = loadModule('src/lib/mcp-server/config/consolidated-descriptions.ts')
const { CODE_OUTPUTS } = loadModule('src/lib/mcp-server/code-output-keys.ts')
const { buildCodeActionIndex } = loadModule('src/lib/mcp-server/code-search.ts')
const { executeToolResult } = loadModule('src/lib/mcp-server/tool-response.ts')
const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', {
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
})

const QUERY = 'hypertask_code_query', EXECUTE = 'hypertask_code_execute', SEARCH = 'hypertask_code_search'
const state = {}
test.beforeEach(() => Object.assign(state, { dispatched: [], respond: async () => ({ ok: true }) }))
const tools = [...CONSOLIDATED_TOOL_DESCRIPTIONS.map(({ name }) => name), 'hypertask_chat_reply'].map((name) => ({
  name, description: name, parameters: z.looseObject({}), outputSchema: { type: 'object' },
  execute: async (args) => { state.dispatched.push([name, args]); return JSON.stringify(await state.respond(args)) },
}))
const pairs = (readOnly) => CONSOLIDATED_TOOL_DESCRIPTIONS.flatMap(({ name, actions }) =>
  Object.entries(actions).filter(([, action]) => action.read_only === readOnly).map(([action]) => [name, action]))
const chunks = (list) => Array.from({ length: Math.ceil(list.length / 25) }, (_, index) => list.slice(index * 25, index * 25 + 25))

async function run(toolName, code, agentId = 'agent-a') {
  const tool = (await appendCodeModeTools(tools, 7, { agentId })).find(({ name }) => name === toolName)
  const response = await executeToolResult(tool, { code }, 'caller-token')
  return { failed: response.isError === true, text: response.content[0].text, data: response.structuredContent ?? {} }
}
const attemptAll = (list) => `const refusals = []; for (const [tool, action] of ${JSON.stringify(list)}) {
  try { await hypertask.call(tool, { action, input: {} }) } catch (error) { refusals.push(error.message) }
} return refusals`

test('the query tool refuses every write action before it is dispatched', async () => {
  const writes = pairs(false)
  assert.ok(writes.length > 50)
  for (const batch of chunks(writes)) {
    const { data, text } = await run(QUERY, attemptAll(batch))
    assert.equal(data.result?.length, batch.length, text)
    for (const refusal of data.result) assert.match(refusal, /only runs reads.*was not started; use hypertask_code_execute for writes/)
  }
  assert.deepEqual(state.dispatched, [])
})

test('the query tool refuses calls that are not a documented read', async () => {
  const { data } = await run(QUERY, attemptAll([
    ['hypertask_tasks', 'LIST'], ['hypertask_tasks', undefined], ['hypertask_tasks', ['list']], ['hypertask_tasks', 'constructor'],
    ['hypertask_chat_reply', 'list'], [EXECUTE, 'list'], [SEARCH, 'list'], [QUERY, 'list'],
  ]))
  assert.equal(data.result.length, 8)
  assert.deepEqual(state.dispatched, [])
})

test('a mistyped action names the closest real one and never points at the write tool', async () => {
  const { data } = await run(QUERY, attemptAll([['hypertask_tasks', 'lst'], ['hypertask_tasks', 'LIST'], ['hypertask_tasks', 'constructor']]))
  const [typo, wrongCase, unrelated] = data.result
  assert.equal(typo, "Unknown action 'lst' on tasks. Did you mean 'list'?")
  assert.equal(wrongCase, "Unknown action 'LIST' on tasks. Did you mean 'list'?")
  assert.match(unrelated, /^Unknown action 'constructor' on tasks\. Its actions are .*\blist\b/)
  for (const refusal of data.result) assert.doesNotMatch(refusal, /hypertask_code_execute/)
  assert.deepEqual(state.dispatched, [])
})

test('query and execute both name the closest tool or action and dispatch nothing', async () => {
  for (const mode of [QUERY, EXECUTE]) {
    for (const [code, expected] of [
      ["hypertask.call('hypertask_taskz', { action: 'list', input: {} })", "Unknown tool 'hypertask_taskz'. Did you mean 'hypertask_tasks'?"],
      ['hypertask.taskz.list()', "Unknown tool 'hypertask_taskz'. Did you mean 'hypertask_tasks'?"],
      ['hypertask.tasks.creat({})', "Unknown action 'creat' on tasks. Did you mean 'create'?"],
      ['hypertask.weather.list()', "Unknown tool 'hypertask_weather'. Find the operation with hypertask_code_search."],
    ]) {
      const { data } = await run(mode, `try { await ${code} } catch (error) { return error.message }`)
      assert.equal(data.result, expected, `${mode} ${code}`)
      assert.doesNotMatch(data.result, /hypertask_code_execute/)
    }
  }
  assert.deepEqual(state.dispatched, [])
})

test('only the tool that can write warns that finished writes stay', async () => {
  const code = "await hypertask.tasks.list({ project_id: 15 }); throw new Error('boom')"
  const query = await run(QUERY, code)
  assert.equal(query.failed, true)
  assert.match(query.text, /^boom[^]*Calls started: #1 hypertask_tasks list ok\./)
  assert.doesNotMatch(query.text, /Finished writes are not rolled back/)
  const execute = await run(EXECUTE, code)
  assert.equal(execute.failed, true)
  assert.match(execute.text, /Finished writes are not rolled back/)
})

test('the query tool dispatches every read action', async () => {
  const reads = pairs(true)
  for (const batch of chunks(reads)) assert.deepEqual((await run(QUERY, attemptAll(batch))).data.result, [])
  assert.deepEqual(state.dispatched.map(([name, { action }]) => [name, action]), reads)
})

test('query reads overlap up to four at a time while execute stays serial', async () => {
  for (const [tool, accepts] of [[QUERY, (peak) => peak > 1 && peak <= 4], [EXECUTE, (peak) => peak === 1]]) {
    let inFlight = 0, peak = 0
    state.respond = async ({ input }) => {
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(() => resolve(inFlight--), 60))
      return { id: input.project_id }
    }
    const { data, text } = await run(tool, 'return Promise.all([1, 2, 3, 4, 5, 6].map((project_id) => hypertask.tasks.list({ project_id })))')
    assert.deepEqual(data.result, [1, 2, 3, 4, 5, 6].map((id) => ({ id })), text)
    assert.ok(accepts(peak), `${tool} peaked at ${peak}`)
  }
})

test('a third script from one caller is refused, other callers still run, and slots come back', async () => {
  const releases = []
  const bothHeld = new Promise((held) => {
    state.respond = () => new Promise((resolve) => { if (releases.push(() => resolve({ ok: true })) === 2) held() })
  })
  const running = [run(QUERY, 'return hypertask.tasks.list()'), run(EXECUTE, 'return hypertask.tasks.list()')]
  await bothHeld
  const third = await run(QUERY, 'return 1')
  assert.equal(third.failed, true)
  assert.match(third.text, /^too_many_concurrent_scripts: 2 scripts are already running/)
  assert.deepEqual(third.data.calls, [])
  for (const other of ['agent-b', null]) assert.equal((await run(QUERY, 'return 1', other)).data.result, 1)
  releases.forEach((release) => release())
  for (const { failed, text } of await Promise.all(running)) assert.equal(failed, false, text)
  for (let attempt = 0; attempt < 3; attempt++) assert.match((await run(QUERY, "throw new Error('boom')")).text, /^boom/)
  assert.equal((await run(QUERY, 'return 1')).data.result, 1)
})

test('the fluent form sends the same call as hypertask.call', async () => {
  assert.equal((await run(QUERY, 'return hypertask.tasks.list({ project_id: 15 }, { limit: 20 })')).failed, false)
  assert.equal((await run(QUERY, "return hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 }, limit: 20 })")).failed, false)
  const [fluent, plain] = state.dispatched
  assert.deepEqual(fluent, plain)
  assert.deepEqual(plain, ['hypertask_tasks', { action: 'list', input: { project_id: 15 }, limit: 20 }])
  state.dispatched = []
  assert.equal((await run(QUERY, 'await hypertask; await hypertask.tasks; JSON.stringify(hypertask.tasks); return Object.isFrozen(hypertask)')).data.result, true)
  assert.deepEqual(state.dispatched, [])
})

test('the tools advertise honest hints and the search tool lists every action', async () => {
  const listed = new Map((await appendCodeModeTools(tools, 7, { lean: true })).map((tool) => [tool.name, tool]))
  assert.deepEqual([...listed.keys()], [SEARCH, EXECUTE, QUERY])
  assert.deepEqual(listed.get(QUERY).annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
  assert.deepEqual(listed.get(EXECUTE).annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true })
  assert.ok(listed.get(SEARCH).description.includes(buildCodeActionIndex()))
  assert.ok(CODE_OUTPUTS.hypertask_tasks.get.keys.includes('description'))
})

test('a rethrow in a catch the script never awaits fails the run', async () => {
  state.respond = async () => { throw new Error('Column is locked') }
  const lost = await run(EXECUTE, "hypertask.tasks.move().catch(() => { throw new Error('rethrown') }); return 'ok'")
  assert.equal(lost.failed, true)
  assert.match(lost.text, /without awaiting a call that failed: rethrown/)
  const handled = await run(EXECUTE, "try { await hypertask.tasks.move().catch((error) => { throw error }) } catch { return 'handled' }")
  assert.equal(handled.data.result, 'handled', handled.text)
  assert.equal(handled.data.warning, 'Some calls failed; check calls')
  state.respond = async () => ({ ok: true })
  assert.equal('warning' in (await run(EXECUTE, 'return hypertask.tasks.move()')).data, false)
})
