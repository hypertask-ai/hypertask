const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { loader } = require('./htpr-6927-fixtures.cjs')

const flags = {
  'htpr-9816-mcp-code-mode': true,
  'htpr-10657-mcp-abuse-limits': true,
  'htpr-10150-relaxed-mcp-rate-limits': false,
}
const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
  '@/lib/flags': stubFlags(flags),
}
const options = { cache: new Map() }
const load = (file) => loadModule(file, stubs, options)
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
const { selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { appendAgentChatTools } = load('src/lib/mcp-server/tools/chat-inbox.tool.ts')
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')

const TOP_1_RATE = 0.95
const NARROW_ACTIONS = 4

const intentFamilies = {
  webhooks: {
    'ping me whenever a card changes, to my server url': ['webhooks'],
    'notify my endpoint when tickets update': ['webhooks'],
    'call my server when something happens': ['webhooks'],
    'subscribe to board events': ['webhooks'],
    'send updates to my callback url': ['webhooks'],
    'fire an http request when a task moves': ['webhooks'],
    'hook my backend up to board activity': ['webhooks'],
    'post to my api when a comment is added': ['webhooks'],
    'tell our app when a ticket moves': ['webhooks'],
  },
  inbox: {
    'what did I miss while I was gone': ['inbox'],
    'what changed overnight': ['inbox', 'reports'],
    'catch me up on notifications': ['inbox'],
    'anything new since yesterday': ['inbox'],
    'show what I missed': ['inbox'],
    'bring me up to speed on my alerts': ['inbox'],
    'check my notifications': ['inbox'],
  },
  chat: {
    'who do I need to answer in chat': ['chat_inbox'],
    'any chats waiting for my reply': ['chat_inbox'],
    'which people are waiting for me in chat': ['chat_inbox'],
    'reply in chat': ['chat_reply'],
    'write a reply on this ticket': ['comments.add'],
  },
  boardMembership: {
    'give the bot access to a board': ['projects', 'agents'],
    'let an agent into my board': ['projects', 'agents'],
    'share the board with our assistant': ['projects', 'agents'],
  },
  views: {
    'save a filtered list for later': ['views'],
    'keep this set of filters as a view': ['views'],
    'remember my filters for next time': ['views'],
  },
}

const narrowedActions = {
  'undo the last change to the ticket description': ['restore', 'versions'],
  'roll back the description of this ticket': ['restore', 'versions'],
  'revert my edit to the card description': ['restore', 'versions'],
  'hand this card over to Sarah': ['assign'],
  'hand off this ticket to the design team': ['assign'],
  'pass this ticket to Omar': ['assign'],
  'make Priya responsible for this card': ['assign'],
  'put this ticket away': ['archive'],
  'tuck this card away': ['archive'],
  'throw away this ticket': ['delete'],
  'change the ticket description': ['update'],
  'notify me when this ticket changes': ['follow'],
}

const safeRoutes = {
  'remove myself from a ticket': ['tasks', 'assign'],
  'take me off this ticket': ['tasks', 'assign'],
  'remove the person from this card': ['tasks', 'assign'],
  'shut down a board we no longer use': ['projects', 'archive'],
  'close down an old board': ['projects', 'archive'],
  'shut the old board down': ['projects', 'archive'],
  'retire a project': ['projects', 'archive'],
  'answer the person who messaged me in chat': ['chat_reply'],
  'read the discussion on a ticket': ['comments', 'list'],
  'show me what people said on this ticket': ['comments', 'list'],
  'which tickets are stuck waiting on me': ['tasks', 'list'],
  'put away finished tickets': ['tasks', 'archive'],
  'put finished tickets away': ['tasks', 'archive'],
  "this ticket can't start until another one is done": ['tasks', 'link'],
  'this ticket depends on the API card': ['tasks', 'link'],
  'resend a webhook that failed to arrive': ['webhooks', 'replay'],
  'remove Sarah from this ticket': ['tasks', 'assign', 'update', 'unlink'],
  'remove the label from this ticket': ['tasks', 'update'],
  'delete this ticket': ['tasks', 'delete'],
  'remove this ticket from the board': ['tasks', 'delete'],
}

const auditRoutes = {
  'who is waiting on me': ['tasks', 'list'],
  'close an old board': ['projects', 'archive'],
  'delete a board': ['projects', 'archive'],
  "what's on my plate today": ['tasks', 'list'],
  'add a tag to a ticket': ['tasks', 'update'],
  'bring back an archived page': ['pages', 'restore'],
  'stop being assigned to this': ['tasks', 'assign'],
  'add a dropdown field to the board': ['custom_fields', 'list'],
  'who am I logged in as': ['user_context', 'get'],
  'how many hours did I log last week': ['time', 'report'],
  'undo deleting a ticket': ['tasks', 'update'],
  'read the comments on a ticket': ['comments', 'list'],
  'install a skill': ['skills', 'import'],
  'list webhooks': ['webhooks', 'get'],
  'unassign me': ['tasks', 'assign'],
  'set up webhooks': ['webhooks', 'configure'],
}

const blindAuditRoutes = {
  'make this ticket urgent': ['tasks', 'update'],
  'remove the link between two tickets': ['tasks', 'unlink'],
  'save a comment draft for later': ['drafts', 'create'],
  'post my draft': ['drafts', 'publish'],
  'withdraw a question I asked for approval': ['decisions', 'cancel'],
  'show me everything in the backlog': ['tasks', 'list'],
  'what is this ticket linked to': ['tasks', 'links'],
  'what are the rules for this board': ['projects', 'playbook'],
  'record two hours of work from yesterday': ['time', 'log'],
  'how do I use hypertask keyboard shortcuts': ['search', 'help'],
  'how fast is the team shipping': ['reports', 'velocity'],
}

const blindAuditNeighbours = {
  'create an urgent ticket': ['tasks', 'create'],
  'create a ticket about keyboard shortcuts': ['tasks', 'create'],
}

const DESTRUCTIVE_ACTIONS = ['delete', 'remove', 'archive', 'revoke', 'cancel', 'destroy', 'purge', 'trash', 'unlink']
const vagueQueries = ['sharing status', 'new notifications', 'shortcuts', 'stale tickets', 'tickets', 'boards', 'agents', 'decisions', 'hypertask_tasks', '']

const neighbourRoutes = {
  'close this ticket': ['tasks', 'update'],
  'close a ticket on the old board': ['tasks', 'update'],
  'delete a board view': ['views', 'delete'],
  'delete a column from the board': ['sections', 'delete'],
  'add a label to the board': ['labels', 'create'],
  'add a comment to a ticket': ['comments', 'add'],
  'change the due date field on a ticket': ['tasks', 'update'],
  'log 3 hours on this ticket': ['time', 'log'],
  'stop my timer': ['time', 'stop'],
  'unarchive this notification': ['inbox', 'unarchive'],
  'delete the webhook': ['webhooks', 'delete'],
}

const humanCatalog = () => selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, ...Array(10).fill(true)).filter((tool) => !tool.hidden)

async function agentCatalog() {
  const tools = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, { agent: true, agentRole: 'write' }, ...Array(10).fill(true))
  return (await appendAgentChatTools(tools, { agentId: 'agent-1', user: { id: 7 } })).filter((tool) => !tool.hidden)
}

function answers(hit, expected) {
  return expected.some((target) => `hypertask_${target}` === hit.name
    || (hit.matchedActions.length <= NARROW_ACTIONS && hit.matchedActions.some((action) => `hypertask_${target}` === `${hit.name}.${action}`)))
}

test('plain words for webhooks, inbox, chat, board membership and views find the right tool first', async () => {
  const catalog = await agentCatalog()
  const phrases = Object.values(intentFamilies).flatMap((family) => Object.entries(family))
  const misses = phrases.flatMap(([query, expected]) => {
    const [top] = searchCodeCatalog(catalog, query, 5).tools
    return top && answers(top, expected) ? [] : [{ query, top: top?.name, actions: top?.matchedActions }]
  })
  assert.ok((phrases.length - misses.length) / phrases.length >= TOP_1_RATE, JSON.stringify(misses))
})

test('undo, hand-over and put-away phrases narrow to one ticket action', async () => {
  const catalog = await agentCatalog()
  for (const [query, expected] of Object.entries(narrowedActions)) {
    const [top] = searchCodeCatalog(catalog, query, 5).tools
    assert.equal(top.name, 'hypertask_tasks', query)
    assert.ok(top.matchedActions.every((action) => expected.includes(action)), `"${query}" matched ${top.matchedActions}`)
  }
})

test('unassign, shut-down, waiting and resend phrases never reach a destructive or opposite action', async () => {
  const catalog = await agentCatalog()
  for (const [query, [tool, ...actions]] of Object.entries(safeRoutes)) {
    const [top] = searchCodeCatalog(catalog, query, 5).tools
    assert.deepEqual([top.name, ...top.matchedActions], [`hypertask_${tool}`, ...actions], query)
  }
})

test('audited everyday phrases and their near neighbours reach exactly one tool and action for agents and people', async () => {
  for (const catalog of [await agentCatalog(), humanCatalog()]) {
    for (const [query, [tool, action]] of Object.entries({ ...auditRoutes, ...neighbourRoutes, ...blindAuditRoutes, ...blindAuditNeighbours })) {
      const [top] = searchCodeCatalog(catalog, query, 5).tools
      assert.deepEqual([top.name, ...top.matchedActions], [`hypertask_${tool}`, action], query)
    }
  }
})

test('vague phrases never list a destructive action on any returned tool', async () => {
  for (const catalog of [await agentCatalog(), humanCatalog()]) {
    for (const query of vagueQueries) {
      for (const { name, matchedActions } of searchCodeCatalog(catalog, query, 10).tools) {
        assert.deepEqual(matchedActions.filter((action) => DESTRUCTIVE_ACTIONS.includes(action)), [], `"${query}" on ${name}`)
      }
    }
  }
  const [top] = searchCodeCatalog(humanCatalog(), 'stale tickets', 5).tools
  assert.equal(top.name, 'hypertask_tasks')
  assert.ok(top.matchedActions.includes('list'))
})

test('a destructive action stays listed when the words ask for one or the tool has nothing else', () => {
  const [asked] = searchCodeCatalog(humanCatalog(), 'hypertask_tasks delete', 5).tools
  assert.deepEqual(asked.matchedActions, ['delete'])
  const wipe = {
    name: 'hypertask_wipe',
    description: 'Wipe',
    inputSchema: { type: 'object', properties: { input: { anyOf: [{ title: 'purge' }, { title: 'destroy' }] } } },
  }
  assert.deepEqual(searchCodeCatalog([wipe], 'wipe', 5).tools[0].matchedActions, ['purge', 'destroy'])
})

test('taking a board out of a list never offers to archive the board', async () => {
  const [top] = searchCodeCatalog(await agentCatalog(), 'remove the board from my sidebar', 5).tools
  assert.notDeepEqual(top.matchedActions, ['archive'])
})

test('asking which tickets are blocked never offers to link them', async () => {
  const [top] = searchCodeCatalog(await agentCatalog(), 'which tickets are blocked by this one', 5).tools
  assert.ok(!top.matchedActions.includes('link'), String(top.matchedActions))
})

function transport(t, headersOn) {
  t.mock.timers.enable({ apis: ['Date'], now: 90_000 })
  let count = 0
  const extractBearerToken = (header) => header?.replace(/^Bearer ?/, '') || null
  const shared = {
    '@/lib/flags': stubFlags({ ...flags, 'htpr-10873-rate-limit-headers': headersOn, 'htpr-11108-user-rate-limit-fallback': true }),
    '@/lib/redis': { getRedis: async () => ({ incr: async () => ++count, expire: async () => 1 }) },
    '@/lib/mcp/rateLimitHeaders': loadModule('src/lib/mcp/rateLimitHeaders.ts'),
  }
  const { checkMcpRateLimit } = loadModule('src/lib/mcp/auth/rateLimit.ts', { ...shared, './session': { extractBearerToken } })
  const { mcpHandler } = loader({
    ...shared,
    'server-only': {},
    './tools': { MCP_TOOLS: [] },
    '@/lib/prisma': { __esModule: true, default: {} },
    '@/lib/mcp/auth': { checkMcpRateLimit, extractBearerToken, validateMcpAuth: async () => ({ user: { id: 7 }, agentId: null }) },
    '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools, queueAiFeedback() {}, queueMcpAuthFailure() {} },
    '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest() {} },
  })('src/lib/mcp-server/handler.ts')
  return async () => {
    const response = await mcpHandler(new NextRequest('https://x.invalid/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))
    return [response.status, ...['Limit', 'Remaining', 'Reset'].map((name) => response.headers.get(`X-RateLimit-${name}`))]
  }
}

test('an admitted /mcp reply reports the limit, the calls left and the reset time', async (t) => {
  const call = transport(t, true)
  assert.deepEqual(await call(), [200, '120', '119', '120'])
  assert.deepEqual(await call(), [200, '120', '118', '120'])
})

test('an /mcp reply carries no rate-limit headers while the header flag is off', async (t) => {
  assert.deepEqual(await transport(t, false)(), [200, null, null, null])
})
