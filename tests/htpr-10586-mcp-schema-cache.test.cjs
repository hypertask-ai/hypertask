'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
}
const flags = [true, true, true, true, true, true, true, true, true, true, true]
const callers = { human: {}, agentRead: { agent: true, agentRole: 'read' }, actAsAgent: { actAsAgent: true }, teamScoped: { teamScoped: true } }

function instance() {
  const options = { cache: new Map() }
  const load = (file) => loadModule(file, stubs, options)
  const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
  const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
  const { selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
  const { jsonSchemaFor } = load('src/lib/mcp-server/deferred-tools.ts')
  const cache = load('src/lib/mcp-server/jsonSchemaCache.ts')
  const catalog = (caller) => selectMcpTools(resolvePortableTools(MCP_TOOLS), true, caller, ...flags)
  return { MCP_TOOLS, resolvePortableTools, catalog, jsonSchemaFor, cache }
}

const warm = instance()
const visible = (tools) => tools.filter((tool) => !tool.hidden)

test('repeated catalogs share one frozen schema per tool, including list-query tools', () => {
  const first = visible(warm.catalog(callers.human))
  const second = visible(warm.catalog(callers.human))
  assert.ok(first.length > 10)
  for (const [index, tool] of first.entries()) {
    const again = second[index]
    assert.equal(again.parameters, tool.parameters, tool.name)
    const variants = tool.inputSchema.properties.input.anyOf
    assert.ok(variants.length > 0, tool.name)
    variants.forEach((variant, position) => assert.equal(again.inputSchema.properties.input.anyOf[position].properties, variant.properties, `${tool.name}/${variant.title}`))
    assert.ok(Object.isFrozen(variants[0].properties), tool.name)
  }
  const listTasks = warm.resolvePortableTools(warm.MCP_TOOLS).find((tool) => tool.name === 'hypertask_list_tasks')
  assert.equal(warm.resolvePortableTools(warm.MCP_TOOLS).find((tool) => tool.name === 'hypertask_list_tasks').parameters, listTasks.parameters)
})

test('interleaved callers on a warm cache match a cold build exactly', () => {
  for (const name of ['agentRead', 'actAsAgent', 'human', 'teamScoped', 'agentRead']) warm.catalog(callers[name])
  for (const [name, caller] of Object.entries(callers)) {
    const cold = instance()
    assert.deepEqual(JSON.parse(JSON.stringify(warm.catalog(caller).map((tool) => [tool.name, tool.inputSchema ?? null]))), JSON.parse(JSON.stringify(cold.catalog(caller).map((tool) => [tool.name, tool.inputSchema ?? null]))), name)
  }
})

test('a caller cannot mutate a cached schema for the next caller', () => {
  const tool = visible(warm.catalog(callers.human)).find((candidate) => candidate.name === 'hypertask_tasks')
  const variant = tool.inputSchema.properties.input.anyOf[0]
  const before = JSON.stringify(variant)
  assert.throws(() => { variant.properties.injected = { type: 'string' } }, TypeError)
  assert.throws(() => { delete variant.properties[Object.keys(variant.properties)[0]] }, TypeError)
  const listed = warm.jsonSchemaFor(warm.MCP_TOOLS[0].parameters)
  assert.throws(() => { listed.type = 'string' }, TypeError)
  assert.equal(warm.jsonSchemaFor(warm.MCP_TOOLS[0].parameters), listed)
  assert.equal(JSON.stringify(visible(warm.catalog(callers.human)).find((candidate) => candidate.name === 'hypertask_tasks').inputSchema.properties.input.anyOf[0]), before)
})

test('frozenJsonSchema builds once per owner and key and detaches from the built object', () => {
  const { frozenJsonSchema, memoizeFor } = warm.cache
  const owner = {}
  let builds = 0
  const built = { type: 'object', properties: { a: { type: 'string' } } }
  const first = frozenJsonSchema(owner, 'k', () => { builds++; return built })
  built.properties.a.type = 'number'
  assert.equal(frozenJsonSchema(owner, 'k', () => { builds++; return {} }), first)
  assert.equal(builds, 1)
  assert.equal(first.properties.a.type, 'string')
  assert.notEqual(frozenJsonSchema(owner, 'other', () => ({ type: 'object' })), first)
  assert.notEqual(frozenJsonSchema({}, 'k', () => ({ type: 'object' })), first)
  assert.equal(memoizeFor(owner, 'k', () => 'plain'), 'plain')
})

test('bench seed bodies assign tasks through the create endpoint validator', async () => {
  const { seedTaskBody } = await import('../scripts/speed/mcp-api-bench.mjs')
  const { validateCreateTaskBody } = loadModule('src/lib/mcp/tasks/validators.ts', stubs)
  const fixture = { callers: { owner: { id: 8 }, member: { id: 9 } }, boards: [{ id: 10, columns: [{ id: 19 }] }, { id: 11, columns: [{ id: 21 }] }] }
  const assigned = { 8: 0, 9: 0 }
  for (const boardIndex of [0, 1]) for (let index = 0; index < 10; index++) {
    const validation = validateCreateTaskBody(seedTaskBody(fixture, boardIndex, index), null)
    assert.equal(validation.valid, true)
    assert.equal(validation.data.assignee_ids.length, 1)
    assigned[validation.data.assignee_ids[0]]++
  }
  assert.deepEqual(assigned, { 8: 10, 9: 10 })
})
