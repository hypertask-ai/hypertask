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
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')
const { searchToolCatalog } = load('src/lib/mcp-server/deferred-tools.ts')

const catalogFor = (caller) => selectMcpTools(resolvePortableTools(MCP_TOOLS), true, caller, CALLER_CATALOG_OPTIONS).filter((tool) => !tool.hidden)
const person = catalogFor({})
const agent = catalogFor({ agent: true, agentRole: 'write' })
const withoutTokens = person.filter(({ name }) => name !== 'hypertask_tokens')

function assertRoute(catalog, query, tool, action) {
  const [top] = searchCodeCatalog(catalog, query, 5).tools
  assert.deepEqual([top?.name, top?.matchedActions[0]], [`hypertask_${tool}`, action], query)
}

test('agent progress routes to the agent log lane and replies stay comments', () => {
  for (const catalog of [person, agent]) {
    for (const query of ['log progress on ticket', 'log agent progress', 'record claim', 'record agent handoff', 'post handoff note', 'save branch status']) {
      assertRoute(catalog, query, 'comments', 'add')
      assert.match(searchCodeCatalog(catalog, query, 5).guidance, /kind: "activity"/)
      assert.equal(searchToolCatalog(catalog, query)[0].name, 'hypertask_comments')
    }
    assertRoute(catalog, 'reply to user on ticket', 'comments', 'add')
    assert.doesNotMatch(searchCodeCatalog(catalog, 'reply to user on ticket', 5).guidance ?? '', /activity/)
  }
})

function assertRefused(catalog, query, reason) {
  const { tools, guidance } = searchCodeCatalog(catalog, query, 5)
  assert.deepEqual(tools, [], query)
  assert.match(guidance, reason, query)
}

test('questions reach a read action and waiting reaches the waiting action', () => {
  for (const [query, tool, action] of [
    ['show high priority tickets', 'tasks', 'list'],
    ['which tickets are high priority', 'tasks', 'list'],
    ['set high priority on a ticket', 'tasks', 'update'],
    ['mark as blocked waiting on Sam', 'tasks', 'waiting_on'],
    ['this ticket is blocked on Sam', 'tasks', 'waiting_on'],
    ['show me how to archive tickets', 'tasks', 'archive'],
    ['show me how to configure webhooks', 'webhooks', 'configure'],
    ['HTPR-12 is blocked on Sam', 'tasks', 'waiting_on'],
    ['which tickets are blocked on Sam', 'tasks', 'list'],
    ['guide for getting started', 'search', 'help'],
    ['how do I get started', 'search', 'help'],
    ['find docs about onboarding', 'pages', 'search'],
  ]) assertRoute(person, query, tool, action)
})

test('a request that only names a field still finds the tool that takes it', () => {
  for (const query of ['change sorting', 'change visibility']) {
    assert.ok(searchCodeCatalog(person, query, 5).tools.some(({ name }) => name === 'hypertask_views'), query)
  }
})

test('an API token request reaches the token tool or is refused, never a webhook', () => {
  for (const query of ['rotate my api token', 'create a PAT']) assertRoute(person, query, 'tokens', 'mint')
  assert.ok(searchCodeCatalog(person, 'rotate my api token', 10).tools.every(({ name }) => name !== 'hypertask_webhooks'))
  for (const query of ['rotate my api token', 'create a personal access token']) assertRefused(withoutTokens, query, /API token management is not available to this caller/)
  assertRoute(withoutTokens, 'rotate the webhook secret', 'webhooks', 'rotate')
})

test('access and profile requests are refused only for callers without that action', () => {
  assertRefused(person, 'request access to a board', /No tool requests access/)
  assertRoute(agent, 'request access to a board', 'agents', 'request_board_access')
  assertRefused(agent, 'change my display name', /cannot change a profile/)
  assertRoute(person, 'change my display name', 'user_context', 'profile')
  assertRoute(person, 'invite a member to the board', 'projects', 'invite_member')
})

test('requests no tool can do return no tools and a reason', () => {
  for (const [query, reason] of [
    ['set up a slack integration', /third-party integrations/], ['connect to jira', /third-party integrations/], ['github integration', /third-party integrations/],
    ['dark mode', /theme/], ['change the font size', /theme/],
    ['translate this ticket to French', /translates text/],
    ['merge two tickets', /merges tickets/], ['combine duplicate tasks', /merges tickets/],
    ['change my password', /password/],
    ['order a pizza', /No Hypertask tool matches/], ["what's the weather today", /No Hypertask tool matches/], ['book a flight before Friday', /No Hypertask tool matches/],
  ]) assertRefused(person, query, reason)
})

test('tickets that only mention an unsupported request still find their tool', () => {
  for (const query of ['create a ticket about slack integration', 'create a ticket to add dark mode', 'create a ticket to translate the page', 'create a ticket about api tokens']) {
    assertRoute(person, query, 'tasks', 'create')
  }
})
