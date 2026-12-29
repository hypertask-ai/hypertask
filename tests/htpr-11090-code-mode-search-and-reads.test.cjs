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
const { executeToolResult } = load('src/lib/mcp-server/tool-response.ts')
const { appendCodeModeTools } = load('src/lib/mcp-server/code-mode.ts')
const { CODE_SEARCH_MAX_BYTES, searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')
const { agentChatInstructions, handleStatelessMcpRequest } = load('src/lib/mcp-server/stateless-http.ts')

const DESTRUCTIVE_ACTIONS = ['delete', 'remove', 'archive', 'revoke', 'cancel', 'destroy', 'purge', 'trash', 'unlink']
const upstream = Array.from({ length: 60 }, (_, index) => ({
  id: index + 1, ticketNumber: `HTPR-${index + 1}`, title: `Ticket ${index + 1}`, section: 'Doing', assignees: [], dueDate: null,
}))
const calls = []
const tools = selectMcpTools(resolvePortableTools(MCP_TOOLS).map((tool) => ({
  ...tool,
  execute: async (args) => {
    calls.push(args)
    return JSON.stringify({ success: true, tasks: upstream.slice(0, args.limit) })
  },
})), true, {}, CALLER_CATALOG_OPTIONS)
const catalog = tools.filter((tool) => !tool.hidden)
const search = (query, limit = 10) => searchCodeCatalog(catalog, query, limit)
const listTasks = async (args) => {
  const result = await executeToolResult(tools.find((tool) => tool.name === 'hypertask_tasks'), { action: 'list', ...args }, 'token')
  assert.notEqual(result.isError, true, result.content[0].text)
  return result.structuredContent
}
const initialize = async (served) => {
  const response = await handleStatelessMcpRequest(new Request('https://x.invalid/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
  }), { token: 'fixture', clientId: '7' }, served, { recordAnalytics: () => {} })
  return (await response.json()).result.instructions
}

test('a negated or undone destructive word never offers a destructive action on any result', () => {
  for (const query of [
    'undo delete', 'undo archive', 'undo unlink', 'undo delete a page', 'undelete',
    'do not delete anything, just list tasks', "don't archive, show me the board", 'dont delete or archive tickets, list them',
    'list tasks without deleting them', "I don't want to delete anything, show my tickets", 'show tickets that are not archived',
  ]) {
    const { tools: hits } = search(query)
    assert.ok(hits.length > 0, query)
    for (const { name, matchedActions } of hits) {
      assert.deepEqual(matchedActions.filter((action) => DESTRUCTIVE_ACTIONS.includes(action)), [], `"${query}" on ${name}`)
    }
  }
})

test('negated, undone and held-out phrases reach the action the person asked for', () => {
  for (const [query, name, action] of [
    ['undo delete', 'tasks', 'update'],
    ['undo delete a page', 'pages', 'restore'],
    ['do not delete anything, just list tasks', 'tasks', 'list'],
    ["don't archive, show me the board", 'projects', 'list'],
    ['archive this ticket instead of deleting it', 'tasks', 'archive'],
    ["don't forget to delete the ticket", 'tasks', 'delete'],
    ['which tickets have no owner', 'tasks', 'list'],
    ['turn off a webhook', 'webhooks', 'configure'],
    ['burn down of the last sprint', 'reports', 'velocity'],
    ['mention someone on a ticket', 'comments', 'add'],
    ['set story points on a ticket', 'tasks', 'update'],
  ]) {
    const [top] = search(query, 5).tools
    assert.deepEqual([top.name, ...top.matchedActions], [`hypertask_${name}`, action], query)
  }
})

test('a query without readable words returns no tools and says why, while a blank query still lists the catalog', () => {
  for (const query of ['タスクを作成', '???', 'do not delete', "please don't delete anything"]) {
    const { tools: hits, guidance } = search(query)
    assert.deepEqual(hits, [], query)
    assert.match(guidance, /^No tools matched query/)
  }
  assert.ok(search('').tools.length > 0)
  assert.ok(search('all').tools.length > 0)
})

test('ticket searches name the row keys a concise read returns and stay inside the byte cap', async () => {
  const payload = search('list tasks', 5)
  const rows = payload.tools[0].resultRows.list
  const [row] = (await listTasks({ input: { project_id: 15 } })).data.tasks
  assert.equal(rows, `data.tasks[]: ${Object.keys(row).join(', ')}`)
  assert.ok(Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload })) <= CODE_SEARCH_MAX_BYTES)
})

test('a nested limit is honoured up to 50 rows and an explicit outer limit still wins', async () => {
  for (const [args, expected] of [
    [{ input: { project_id: 15, limit: 50 } }, 50],
    [{ input: { project_id: 15, limit: 100 } }, 50],
    [{ input: { project_id: 15 } }, 20],
    [{ input: { project_id: 15, limit: 50 }, limit: 5 }, 5],
    [{ input: { project_id: 15 }, limit: 50 }, 50],
  ]) {
    const { data, pagination } = await listTasks(args)
    assert.equal(data.tasks.length, expected, JSON.stringify(args))
    assert.equal(pagination.limit, expected)
    assert.equal(calls.at(-1).limit, expected)
  }
})

test('fields accepts the ticket name that concise rows use and asks the API for ticketNumber', async () => {
  for (const [fields, sent] of [['ticket,title', 'ticketNumber,title'], [['ticket', 'title'], ['ticketNumber', 'title']]]) {
    const { data } = await listTasks({ input: { project_id: 15, fields, limit: 1 } })
    assert.deepEqual(data.tasks, [{ ticket: 'HTPR-1', title: 'Ticket 1' }])
    assert.deepEqual(calls.at(-1).fields, sent)
  }
})

test('initialize explains boards, tickets and Code Mode in both modes and keeps the sidebar chat text', async () => {
  const chat = { ...catalog[0], name: 'hypertask_chat_inbox' }
  const normal = await initialize(catalog)
  const lean = await initialize(await appendCodeModeTools(tools, 7, { lean: true }))
  const withChat = await initialize([...await appendCodeModeTools(tools, 7), chat])
  for (const text of [normal, lean, withChat]) {
    for (const word of ['Boards are projects', 'Tasks are tickets', 'hypertask_comments', 'hypertask_drafts']) assert.ok(text.includes(word), word)
    assert.ok(text.length < 1500, `${text.length} characters`)
  }
  assert.ok(!normal.includes('hypertask_code_search'))
  for (const text of [lean, withChat]) assert.match(text, /hypertask_code_search[\s\S]*hypertask_code_execute[\s\S]*hypertask\.call/)
  assert.ok(withChat.endsWith(agentChatInstructions([chat])))
})
