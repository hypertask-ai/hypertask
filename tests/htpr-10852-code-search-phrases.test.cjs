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
const { appendCodeModeTools, CODE_SEARCH_NAME } = load('src/lib/mcp-server/code-mode.ts')

const RESPONSE_BYTES = 8192
const TOP_1_RATE = 0.95
const NARROW_ACTIONS = 4

const auditPhrases = {
  'set a deadline': ['hypertask_tasks.update'],
  'add a screenshot to a ticket': ['hypertask_attachments.attach'],
  'upload a pdf to this card': ['hypertask_attachments.attach'],
  'who is assigned to this': ['hypertask_tasks.get', 'hypertask_tasks.context'],
  'who is on this board': ['hypertask_projects.members'],
  'log two hours': ['hypertask_time.log'],
  'how long did I work this week': ['hypertask_time.report'],
  'pause my timer': ['hypertask_time.pause'],
  'move ticket to done': ['hypertask_tasks.move', 'hypertask_tasks.update'],
  'move a card to another column': ['hypertask_tasks.move'],
  'add a new column to the board': ['hypertask_sections.create'],
  'rename this column': ['hypertask_sections.update'],
  'export weekly report': ['hypertask_reports.get', 'hypertask_reports.list', 'hypertask_reports.status_update'],
  'snooze my notification': ['hypertask_inbox'],
  'show unread notifications': ['hypertask_inbox.list'],
  'give this ticket to a teammate': ['hypertask_tasks.assign'],
  'make a copy of a ticket': ['hypertask_tasks.create'],
  'create a task in the backlog column': ['hypertask_tasks.create'],
  'mark a ticket as high priority': ['hypertask_tasks.update'],
  'remind me about this ticket tomorrow': ['hypertask_tasks.follow'],
  'what should I work on next': ['hypertask_tasks.next'],
  'get a public link for a ticket': ['hypertask_tasks.share'],
  'throw away this ticket': ['hypertask_tasks.delete'],
  'find tickets about billing': ['hypertask_search.tasks'],
  'leave a note on a ticket': ['hypertask_comments.add'],
  'delete a comment from a ticket': ['hypertask_comments.delete'],
  'write a wiki page for this ticket': ['hypertask_pages.create'],
  'make a new tag': ['hypertask_labels.create'],
  'change my profile photo': ['hypertask_user_context.profile'],
  'add someone to the board': ['hypertask_projects.invite_member'],
}

const independentPhrases = {
  'show me what\'s on my plate': ['hypertask_tasks.list', 'hypertask_tasks.next'],
  'what should I work on next': ['hypertask_tasks.next'],
  'add a new to-do': ['hypertask_tasks.create'],
  'change the due date of a ticket': ['hypertask_tasks.update'],
  'drag this card over to done': ['hypertask_tasks.move'],
  'give this job to Sarah': ['hypertask_tasks.assign'],
  'throw away this ticket': ['hypertask_tasks.delete', 'hypertask_tasks.archive'],
  'get back a ticket I removed': ['hypertask_tasks.restore'],
  'mark this as blocking another task': ['hypertask_tasks.link'],
  'keep me posted on this ticket': ['hypertask_tasks.follow'],
  'find the ticket about login problems': ['hypertask_search.tasks', 'hypertask_search.semantic'],
  'write a reply on this ticket': ['hypertask_comments.add'],
  'read what people said here': ['hypertask_comments.list'],
  'fix a typo in my note': ['hypertask_comments.update'],
  'remove my message': ['hypertask_comments.delete'],
  'stick that remark to the top': ['hypertask_comments.pin'],
  'make a new column': ['hypertask_sections.create'],
  'rename the In Progress lane': ['hypertask_sections.update'],
  'get rid of an empty column': ['hypertask_sections.delete'],
  'what stages does this board have': ['hypertask_sections.list', 'hypertask_projects.manifest'],
  'start the clock on this': ['hypertask_time.start'],
  'I\'m done, stop timing': ['hypertask_time.stop'],
  'add 30 minutes I forgot to track': ['hypertask_time.log'],
  'how many hours did we spend last week': ['hypertask_time.report'],
  'check my notifications': ['hypertask_inbox.list'],
  'clear this alert from my list': ['hypertask_inbox.archive'],
  'send this ticket to Tom\'s inbox': ['hypertask_inbox.move_task'],
  'write up a new doc for this': ['hypertask_pages.create'],
  'look for our meeting notes page': ['hypertask_pages.search'],
  'go back to an older copy of the page': ['hypertask_pages.restore', 'hypertask_pages.versions'],
  'upload a screenshot to the ticket': ['hypertask_attachments.attach'],
  'invite a colleague to the board': ['hypertask_projects.invite_member'],
  'who is on this board': ['hypertask_projects.members'],
  'start a fresh board for marketing': ['hypertask_projects.create'],
  'tag things with a new category': ['hypertask_labels.create'],
  'save this filter for later': ['hypertask_views.create'],
  'change my profile name': ['hypertask_user_context.profile'],
  'ask my boss to choose an option': ['hypertask_decisions.create'],
  'post my saved draft': ['hypertask_drafts.publish'],
  'tell the makers something is broken': ['hypertask_report_feedback.report'],
}

const phrases = { ...auditPhrases, ...independentPhrases }

async function searchAs(caller) {
  const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, caller, CALLER_CATALOG_OPTIONS)
  const tools = await appendCodeModeTools(catalog, 985)
  const search = tools.find((tool) => tool.name === CODE_SEARCH_NAME)
  return async (query) => {
    const result = await executeToolResult(search, { query }, 'token')
    assert.notEqual(result.isError, true, result.content[0]?.text)
    return { top: result.structuredContent.tools[0], bytes: Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 1, result })) }
  }
}

function answers(hit, expected) {
  return expected.some((target) => target === hit.name
    || (hit.matchedActions.length <= NARROW_ACTIONS && hit.matchedActions.some((action) => target === `${hit.name}.${action}`)))
}

test('everyday phrases rank the right tool and action first within the response cap', async () => {
  const search = await searchAs({})
  const misses = []
  for (const [query, expected] of Object.entries(phrases)) {
    const { top, bytes } = await search(query)
    if (!top || !answers(top, expected)) misses.push({ query, top: top?.name, actions: top?.matchedActions })
    assert.ok(bytes < RESPONSE_BYTES, `"${query}" used ${bytes} bytes`)
  }
  const total = Object.keys(phrases).length
  assert.ok((total - misses.length) / total >= TOP_1_RATE, JSON.stringify(misses))
})

test('listing agents names the action each caller can use', async () => {
  for (const [caller, action] of [[{}, 'list'], [{ agent: true, agentRole: 'write' }, 'presence']]) {
    const { top } = await (await searchAs(caller))('list agents')
    assert.deepEqual([top.name, top.matchedActions], ['hypertask_agents', [action]])
  }
})
