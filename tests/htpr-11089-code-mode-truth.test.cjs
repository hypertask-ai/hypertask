const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { CODE_MODE_LIMITS } = loadModule('src/lib/mcp-server/code-sandbox.ts')
const { executeToolResult, formatToolResponse } = loadModule('src/lib/mcp-server/tool-response.ts')

const tool = (name, execute) => ({ name, description: name, parameters: z.looseObject({}), outputSchema: { type: 'object' }, execute })
const tools = [
  tool('hypertask_echo', async (args) => JSON.stringify({ echoed: args.action ?? null })),
  tool('hypertask_refuse', async () => { throw new Error('Column is locked') }),
  tool('hypertask_partial', async () => JSON.stringify({ success: false, error: 'Attachment upload failed', task: { id: 7, ticketNumber: 'HTPR-7' }, attachments: [] })),
  tool('hypertask_stuck', () => new Promise(() => {})),
]

async function run(code, { abuseLimits = true, stubs = {} } = {}) {
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', {
    '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true, 'htpr-10657-mcp-abuse-limits': abuseLimits }),
    ...stubs,
  })
  const [, execute] = await appendCodeModeTools(tools, 1, { lean: true })
  const response = await executeToolResult(execute, { code }, 'caller-token', { requestId: 'r', clientFingerprint: 'f' })
  return { failed: response.isError === true, text: response.content[0].text, data: response.structuredContent ?? {} }
}
const outcomes = ({ data }) => data.calls?.map(({ index, tool: name, action, ok, inFlight }) => [index, name, action, ok, inFlight === true])

for (const [shape, code] of [
  ['a forgotten await', "hypertask.call('hypertask_refuse', { action: 'create' }); return 'ok'"],
  ['a forgotten await on a then chain', "hypertask.call('hypertask_refuse', { action: 'create' }).then(() => 1); return 'ok'"],
  ['an async forEach', "[1].forEach(async () => { await hypertask.call('hypertask_refuse', { action: 'create' }) }); return 'ok'"],
]) {
  test(`${shape} on a refused call fails the run`, async () => {
    const response = await run(code)
    assert.equal(response.failed, true)
    assert.match(response.text, /without awaiting a call that failed: Column is locked/)
    assert.deepEqual(outcomes(response), [[1, 'hypertask_refuse', 'create', false, false]])
  })
}

test('a refusal the script handles keeps the run successful and stays in the journal', async () => {
  for (const code of [
    "try { await hypertask.call('hypertask_refuse', { action: 'move' }) } catch (error) { return 'handled' }",
    "const late = hypertask.call('hypertask_refuse', { action: 'move' }); await hypertask.call('hypertask_echo', {}); try { await late } catch { return 'handled' }",
    "hypertask.call('hypertask_refuse', { action: 'move' }).catch(() => null); return 'handled'",
  ]) {
    const response = await run(code)
    assert.equal(response.failed, false, response.text)
    assert.equal(response.data.result, 'handled')
    assert.deepEqual(outcomes(response)[0], [1, 'hypertask_refuse', 'move', false, false])
    assert.equal(typeof response.data.calls[0].ms, 'number')
  }
})

test('a script error names finished and in-flight calls', async () => {
  const response = await run(`await hypertask.call('hypertask_echo', { action: 'create' })
hypertask.call('hypertask_stuck', { action: 'update' })
const end = Date.now() + 80
while (Date.now() < end) {}
throw new Error('boom')`)
  assert.equal(response.failed, true)
  assert.match(response.text, /^boom \(line 5\)/)
  assert.match(response.text, /#1 hypertask_echo create ok; #2 hypertask_stuck update in flight/)
  assert.match(response.text, /check any in-flight writes before retrying/)
  assert.deepEqual(outcomes(response), [[1, 'hypertask_echo', 'create', true, false], [2, 'hypertask_stuck', 'update', null, true]])
})

test('a timeout names the call still in flight', { timeout: CODE_MODE_LIMITS.timeoutMs + 10_000 }, async () => {
  const response = await run("await hypertask.call('hypertask_echo', { action: 'create' }); await hypertask.call('hypertask_stuck', { action: 'update' })")
  assert.equal(response.failed, true)
  assert.match(response.text, /timed out; check any in-flight writes before retrying/)
  assert.deepEqual(outcomes(response), [[1, 'hypertask_echo', 'create', true, false], [2, 'hypertask_stuck', 'update', null, true]])
})

test('a partial success keeps its receipt for the script and in the journal', async () => {
  const caught = await run("try { await hypertask.call('hypertask_partial', { action: 'create' }) } catch (error) { return error.receipt.task }")
  assert.deepEqual(caught.data.result, { id: 7, ticketNumber: 'HTPR-7' })
  const uncaught = await run("return hypertask.call('hypertask_partial', { action: 'create' })")
  assert.equal(uncaught.failed, true)
  assert.match(uncaught.text, /partly saved, see receipt/)
  assert.equal(uncaught.data.calls[0].receipt.task.id, 7)
})

for (const [code, pattern] of [
  ['const fine = 1\nconst = 2', /^SyntaxError: .*\(line 2\)/],
  ['const f = () => f(); f()', /stack|recursion/i],
  ["throw new Error('internal board mismatch')", /^internal board mismatch \(line 1\)/],
  ['const board = undefined\n\nreturn board.id', /^TypeError: .*\(line 3\)/],
  [`return 'x'.repeat(${CODE_MODE_LIMITS.maxJsonLength})`, new RegExp(`output is too large: ${CODE_MODE_LIMITS.maxJsonLength + 2} characters, limit ${CODE_MODE_LIMITS.maxJsonLength}`)],
]) {
  test(`"${code.slice(0, 40)}" keeps its own message without blaming the server or permissions`, async () => {
    const response = await run(code)
    assert.equal(response.failed, true)
    assert.match(response.text, pattern)
    assert.doesNotMatch(response.text, /service could not complete|permissions/)
  })
}

test('console.log is returned up to 4 KB on success and on error', async () => {
  const logged = await run("console.log('moved', { id: 7 }); console.log('x'.repeat(9000)); return 1")
  assert.equal(logged.data.result, 1)
  assert.equal(logged.data.logs[0], 'moved {"id":7}')
  assert.ok(logged.data.logs.join('\n').length <= 4096)
  assert.deepEqual((await run("console.log('before'); throw new Error('boom')")).data.logs, ['before'])
  assert.equal('logs' in (await run('return 1')).data, false)
})

test('a failed limits flag lookup stays on the isolated worker', async () => {
  const response = await run('return 1', {
    abuseLimits: () => { throw new Error('flag store down') },
    stubs: {
      './code-sandbox': { CODE_MODE_LIMITS, executeCodeSandbox: async () => 'main thread' },
      './code-sandbox-host': { executeCodeWorker: async () => 'worker' },
    },
  })
  assert.equal(response.data.result, 'worker')
})

test('a concise single-ticket get includes its description, and lists stay unchanged', () => {
  const task = { id: 1, ticketNumber: 'HTPR-1', title: 'Checkout', section: 'Review', description: 'Steps to reproduce' }
  const concise = (source, serverPaginated = false) => JSON.parse(formatToolResponse(JSON.stringify(source), 'concise', true, 20, 0, serverPaginated)).data.tasks
  assert.equal(concise({ success: true, tasks: [task] })[0].description, 'Steps to reproduce')
  const [long] = concise({ success: true, tasks: [{ ...task, description: 'x'.repeat(2500) }] })
  assert.equal(long.description.length, 2000)
  assert.match(long.description_truncated, /2000 of 2500 characters.*response_format=detailed/)
  for (const rows of [concise({ success: true, tasks: [task, task] }), concise({ success: true, tasks: [task], total: 1 }), concise({ success: true, tasks: [task] }, true)]) {
    assert.equal('description' in rows[0], false)
  }
})
