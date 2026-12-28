const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
}
const options = { cache: new Map() }
const load = (file) => loadModule(file, stubs, options)
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
const { CALLER_CATALOG_OPTIONS, selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { appendCodeModeTools } = load('src/lib/mcp-server/code-mode.ts')
const { handleStatelessMcpRequest } = load('src/lib/mcp-server/stateless-http.ts')

const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, CALLER_CATALOG_OPTIONS)

async function rpc(served, query, method, params = {}) {
  const response = await handleStatelessMcpRequest(new Request(`https://x.invalid/mcp${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }), { token: 'fixture', clientId: '7' }, served, { recordAnalytics: () => {} })
  return (await response.json()).result
}

async function search(query) {
  const result = await rpc(catalog, '?tools=meta', 'tools/call', { name: 'hypertask_search_tools', arguments: { query } })
  assert.notEqual(result.isError, true, query)
  return JSON.parse(result.content[0].text).tools.map((tool) => tool.name)
}

for (const [query, expected] of [
  ['create task', 'hypertask_tasks'],
  ['create a ticket', 'hypertask_tasks'],
  ['move card', 'hypertask_tasks'],
  ['list boards', 'hypertask_projects'],
  ['add comment', 'hypertask_comments'],
  ['create a column', 'hypertask_sections'],
  ['create a task', 'hypertask_tasks'],
  ['list my boards', 'hypertask_projects'],
  ['add comment to ticket', 'hypertask_comments'],
  ['log time on ticket', 'hypertask_time'],
  ['who is waiting on me', 'hypertask_inbox'],
  ["who's still waiting for us?", 'hypertask_inbox'],
]) {
  test(`meta search for "${query}" puts ${expected} first`, async () => {
    assert.equal((await search(query))[0], expected)
  })
}

test('meta search still matches partial words and returns nothing for unknown words', async () => {
  assert.equal((await search('comm'))[0], 'hypertask_comments')
  assert.deepEqual(await search('zzqx vvkw'), [])
})

test('meta-mode instructions name the two listed tools and never the hidden Code Mode tools', async () => {
  const served = await appendCodeModeTools(catalog, 7)
  const listed = (await rpc(served, '?tools=meta', 'tools/list')).tools.map((tool) => tool.name)
  assert.deepEqual(listed, ['hypertask_search_tools', 'hypertask_describe_tool'])

  const { instructions } = await rpc(served, '?tools=meta', 'initialize')
  for (const name of listed) assert.ok(instructions.includes(name), name)
  assert.doesNotMatch(instructions, /hypertask_code_|Code Mode/)
})

test('the default connection keeps its Code Mode instructions', async () => {
  const { instructions } = await rpc(await appendCodeModeTools(catalog, 7), '', 'initialize')
  assert.match(instructions, /hypertask_code_search/)
  assert.doesNotMatch(instructions, /hypertask_search_tools/)
})
