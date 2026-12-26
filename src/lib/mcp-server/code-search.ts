import type { PortableTool } from './stateless-http'
import { summaryForToolName } from './config/tool-summaries'
import { firstSentence, jsonSchemaFor } from './deferred-tools'

export const CODE_SEARCH_MAX_BYTES = 7600

type SchemaNode = {
  title?: string
  description?: string
  type?: string | string[]
  format?: string
  const?: unknown
  enum?: unknown[]
  items?: SchemaNode
  properties?: Record<string, SchemaNode>
  required?: string[]
  anyOf?: SchemaNode[]
  oneOf?: SchemaNode[]
  allOf?: SchemaNode[]
}

type FieldSummary = {
  description?: string
  required?: string[]
  requiredOneOf?: string[]
  fields: Record<string, string>
}

export type CodeSearchTool = {
  name: string
  description: string
  matchedActions: string[]
  inputSchema: { type: 'object'; required?: string[] } & Partial<FieldSummary>
  inputFields?: Record<string, FieldSummary>
}

export type CodeSearchPayload = { tools: CodeSearchTool[]; guidance?: string }

type RankedTool = {
  tool: PortableTool
  schema: SchemaNode
  actions: Map<string, SchemaNode>
  matchedActions: string[]
  score: number
}

const WEIGHTS = { toolName: 100, contextToolName: 50, actionName: 40, actionKeyword: 30, distinctiveAction: 50, contextDistinctiveAction: 25, parameter: 20, parameterDescription: 6, description: 15 }
const CONTEXT_START = /\b(?:to|for|of|in|on|with|from|by|at|about|into|onto|against|until)\b/i
const MAX_TYPE_DEPTH = 2
const MAX_ENUM_VALUES = 12
const NUMBER_CODES = /\d=[\w ]+(?:[,;] \d=[\w ]+)+/
const OMISSION_GUIDANCE = 'Shortened to fit. Search a tool name plus an action, for example "hypertask_tasks create", to get every input field of that action.'

const STOP_WORDS = new Set(
  'a an the to for of in on onto over my me i we you us our they them and or with from by at as about into against until is are was were be been has have had it its one this that these those how do did does can could should will need want would like so just something please all any every everything manage hypertask'.split(' ')
)

const SYNONYMS: Record<string, string> = {
  task: 'ticket issue card todo',
  due: 'deadline',
  project: 'board',
  section: 'column stage lane',
  comment: 'note message remark',
  label: 'tag category',
  time: 'timer hour timesheet',
  inbox: 'notification alert',
  member: 'people person teammate colleague someone',
  page: 'doc document wiki',
  webhook: 'hook',
  attachment: 'attach screenshot image picture photo file pdf upload',
  blocker: 'blocked blocking dependency',
  create: 'add new make post write save jot fresh',
  update: 'edit change modify set fix correct adjust',
  delete: 'remove trash throw discard erase rid drop',
  token: 'key credential',
  search: 'find lookup',
  list: 'show display see what which',
  get: 'read fetch export download',
}

const CANONICAL_WORDS = new Map(
  Object.entries(SYNONYMS).flatMap(([canonical, words]) => words.split(' ').map((word) => [word, canonical] as const))
)

const ACTION_KEYWORDS: Record<string, Record<string, string>> = {
  hypertask_tasks: {
    list: 'overdue due filter queue plate assigned',
    get: 'detail who assigned assignee',
    create: 'duplicate copy clone subtask',
    next: 'work tackle focus',
    update: 'priority due schedule reschedule title description status label estimate size rename name complete close reopen done finish finished',
    move: 'section transfer shift drag push',
    tree: 'subtask child parent',
    link: 'blocker relation relate related connect',
    links: 'list blocker relation',
    unlink: 'delete blocker relation',
    versions: 'history older previous earlier',
    restore: 'version previous undo revert recover bring back',
    assign: 'assignee unassign owner member reassign give delegate',
    follow: 'remind reminder star watch subscribe posted',
    waiting_on: 'update wait stuck',
    share: 'public url link',
    archive: 'hide tuck',
  },
  hypertask_comments: { add: 'reply leave respond', list: 'say said discussion conversation', pin: 'top stick', star: 'bookmark favorite' },
  hypertask_sections: { update: 'rename name reorder', list: 'stage' },
  hypertask_projects: {
    rename: 'name update',
    members: 'list user who',
    invite_member: 'create user share',
    manifest: 'structure',
    github_repos: 'list repository',
    set_github_repos: 'repository',
  },
  hypertask_inbox: { list: 'get unread', archive: 'clear dismiss', unarchive: 'restore bring back undo', move_task: 'send' },
  hypertask_decisions: { answer: 'approve reject choose respond', create: 'ask approval question' },
  hypertask_webhooks: { configure: 'create update setup' },
  hypertask_attachments: { attach: 'create' },
  hypertask_agents: { presence: 'list active online who' },
  hypertask_user_context: {
    get: 'account whoami',
    profile: 'update name photo',
    connections: 'list account oauth',
    features: 'list flag',
  },
  hypertask_pages: { versions: 'history list', restore: 'version previous undo revert' },
  hypertask_reports: { velocity: 'speed metric' },
  hypertask_search: { help: 'doc article', semantic: 'rag', related: 'similar duplicate' },
  hypertask_time: { start: 'track begin', stop: 'finish end', pause: 'break hold', resume: 'continue carry back', log: 'track minute create', report: 'summary total long work spent spend', running: 'list active current ticking' },
  hypertask_tokens: { mint: 'create' },
  hypertask_report_feedback: { report: 'bug create' },
}

function singular(word: string): string {
  if (word.length <= 3 || /(?:ss|us|is)$/.test(word)) return word
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (/(?:ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2)
  return word.endsWith('s') ? word.slice(0, -1) : word
}

function searchTokens(text: string): Set<string> {
  const words = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? []
  return new Set(
    words
      .filter((word) => !STOP_WORDS.has(word))
      .map(singular)
      .map((word) => CANONICAL_WORDS.get(word) ?? word)
  )
}

type ToolIndex = { tool: PortableTool; name: Set<string>; schema: SchemaNode; actions: Map<string, ActionIndex>; description: Set<string>; tokens: Set<string> }
type ActionIndex = { schema: SchemaNode; name: Set<string>; keywords: Set<string>; parameters: Set<string>; parameterDescriptions: Set<string> }

function actionSchemas(schema: SchemaNode): Map<string, SchemaNode> {
  const actions = new Map<string, SchemaNode>()
  for (const variant of schema.properties?.input?.anyOf ?? []) {
    if (variant.title) actions.set(variant.title, variant)
  }
  for (const variant of schema.oneOf ?? []) {
    const action = variant.properties?.action?.const
    if (typeof action === 'string') actions.set(action, variant.properties?.input ?? {})
  }
  return actions
}

function indexTool(tool: PortableTool): ToolIndex {
  const schema = (tool.inputSchema ?? jsonSchemaFor(tool.parameters)) as SchemaNode
  const actions = new Map([...actionSchemas(schema)].map(([action, input]) => {
    const properties = Object.entries(input.properties ?? {})
    return [action, {
      schema: input,
      name: searchTokens(action),
      keywords: searchTokens(ACTION_KEYWORDS[tool.name]?.[action] ?? ''),
      parameters: searchTokens(properties.map(([key]) => key).join(' ')),
      parameterDescriptions: searchTokens(properties.map(([, node]) => node.description ?? '').join(' ')),
    }] as const
  }))
  const description = searchTokens(tool.description.split('\nDo not use when:', 1)[0] ?? '')
  const tokens = new Set([...description, ...[...actions.values()].flatMap(({ parameters, parameterDescriptions }) => [...parameters, ...parameterDescriptions])])
  return { tool, name: searchTokens(tool.name), schema, actions, description, tokens }
}

type Rarity = { action: Map<string, number>; text: Map<string, number> }

function rarityOf(tokens: readonly string[], indexes: readonly ToolIndex[], has: (index: ToolIndex, token: string) => boolean): Map<string, number> {
  return new Map(tokens.map((token) => [token, 1 / Math.max(1, indexes.filter((index) => has(index, token)).length)]))
}

function actionScore(index: ActionIndex, tokens: readonly string[], target: Set<string>, rarity: Rarity): number {
  return tokens.reduce((score, token) => {
    if (index.name.has(token) || index.keywords.has(token)) {
      const distinctive = target.has(token) ? WEIGHTS.distinctiveAction : WEIGHTS.contextDistinctiveAction
      return score + (index.name.has(token) ? WEIGHTS.actionName : WEIGHTS.actionKeyword) + distinctive * (rarity.action.get(token) ?? 0)
    }
    const weight = index.parameters.has(token) ? WEIGHTS.parameter : index.parameterDescriptions.has(token) ? WEIGHTS.parameterDescription : 0
    return score + weight * (rarity.text.get(token) ?? 0)
  }, 0)
}

function rankTool({ tool, name, schema, actions, description }: ToolIndex, tokens: readonly string[], target: Set<string>, rarity: Rarity): RankedTool {
  const named = tokens.filter((token) => name.has(token))
  const qualifiers = tokens.filter((token) => !name.has(token))
  const scores = [...actions].map(([action, index]) => ({ action, score: actionScore(index, qualifiers, target, rarity) }))
  const best = Math.max(0, ...scores.map(({ score }) => score))
  return {
    tool,
    schema,
    actions: new Map([...actions].map(([action, index]) => [action, index.schema])),
    matchedActions: scores.filter(({ score }) => score === best).map(({ action }) => action),
    score: named.reduce((score, token) => score + (target.has(token) ? WEIGHTS.toolName : WEIGHTS.contextToolName), 0)
      + best
      + tokens.reduce((score, token) => score + (description.has(token) ? WEIGHTS.description * (rarity.text.get(token) ?? 0) : 0), 0),
  }
}

function rankTools(tools: readonly PortableTool[], query: string, limit: number): RankedTool[] {
  const words = query.trim().toLowerCase().split(/\s+/)
  const named = tools.filter((tool) => words.includes(tool.name))
  const phrase = query.replace(/\bto-do/gi, 'todo')
  const tokens = [...searchTokens(phrase)]
  const target = searchTokens(phrase.split(CONTEXT_START, 1)[0] ?? '')
  const indexes = (named.length ? named : tools).map(indexTool)
  const rarity = {
    action: rarityOf(tokens, indexes, ({ name, actions }, token) => name.has(token) || [...actions.values()].some((action) => action.name.has(token) || action.keywords.has(token))),
    text: rarityOf(tokens, indexes, (index, token) => index.tokens.has(token)),
  }
  return indexes
    .map((index) => rankTool(index, tokens, target, rarity))
    .filter((ranked) => tokens.length === 0 || named.length > 0 || ranked.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, limit)
}

function fieldType(node: SchemaNode, depth = 0): string {
  if (node.const !== undefined) return String(node.const)
  if (node.enum) {
    const values = node.enum.slice(0, MAX_ENUM_VALUES).map(String)
    return [...values, ...(node.enum.length > MAX_ENUM_VALUES ? ['...'] : [])].join('|')
  }
  const variants = node.anyOf ?? node.oneOf
  if (variants) return [...new Set(variants.map((variant) => fieldType(variant, depth)))].join('|')
  if (node.allOf) return [...new Set(node.allOf.map((part) => fieldType(part, depth)))].join('&')
  if (node.type === 'array') {
    const item = fieldType(node.items ?? {}, depth)
    return /[|&]/.test(item) && !item.startsWith('{') ? `(${item})[]` : `${item}[]`
  }
  if (node.type === 'object' && node.properties && depth < MAX_TYPE_DEPTH) {
    const required = new Set(node.required)
    const fields = Object.entries(node.properties).map(([key, child]) => `${key}${required.has(key) ? '' : '?'}:${fieldType(child, depth + 1)}`)
    return `{${fields.join(',')}}`
  }
  if (Array.isArray(node.type)) return node.type.join('|')
  return node.format ?? node.type ?? 'any'
}

function fieldSummary(node: SchemaNode): string {
  const codes = node.description?.match(NUMBER_CODES)?.[0]
  return codes ? `${fieldType(node)} (${codes})` : fieldType(node)
}

function summarizeFields(schema: SchemaNode): FieldSummary {
  const alternatives = (schema.anyOf ?? []).flatMap((variant) => variant.required ?? [])
  return {
    ...(schema.description ? { description: schema.description } : {}),
    ...(schema.required?.length ? { required: schema.required } : {}),
    ...(alternatives.length ? { requiredOneOf: alternatives } : {}),
    fields: Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, node]) => [key, fieldSummary(node)])),
  }
}

function wireBytes(payload: CodeSearchPayload): number {
  return Buffer.byteLength(JSON.stringify({
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  }))
}

function toolOutline({ tool, actions, matchedActions }: RankedTool): CodeSearchTool {
  return {
    name: tool.name,
    description: summaryForToolName(tool.name, firstSentence(tool.description.replace(/^Does: /, ''))),
    matchedActions,
    inputSchema: { type: 'object', ...(actions.size ? { required: ['action'] } : {}) },
  }
}

function withFields(outline: CodeSearchTool, ranked: RankedTool, action?: string): CodeSearchTool {
  if (action === undefined) {
    return { ...outline, inputSchema: { type: 'object', ...summarizeFields(ranked.schema) } }
  }
  return {
    ...outline,
    inputFields: { ...outline.inputFields, [action]: summarizeFields(ranked.actions.get(action) ?? {}) },
  }
}

export function searchCodeCatalog(tools: readonly PortableTool[], query: string, limit: number): CodeSearchPayload {
  const ranked = rankTools(tools, query, limit)
  const fits = (entries: CodeSearchTool[]) => wireBytes({ tools: entries, guidance: OMISSION_GUIDANCE }) <= CODE_SEARCH_MAX_BYTES
  let entries = ranked.map(toolOutline)
  while (entries.length > 1 && !fits(entries)) entries = entries.slice(0, -1)
  let complete = entries.length === ranked.length
  ranked.slice(0, entries.length).forEach((candidate, index) => {
    const targets = candidate.actions.size ? candidate.matchedActions : [undefined]
    for (const action of targets) {
      const expanded = entries.map((entry, position) => position === index ? withFields(entry, candidate, action) : entry)
      if (fits(expanded)) entries = expanded
      else complete = false
    }
  })
  return { tools: entries, ...(complete ? {} : { guidance: OMISSION_GUIDANCE }) }
}
