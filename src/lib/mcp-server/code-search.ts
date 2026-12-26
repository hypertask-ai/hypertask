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

const WEIGHTS = { toolName: 100, actionName: 40, actionKeyword: 30, description: 5, parameter: 4 }
const MAX_TYPE_DEPTH = 2
const MAX_ENUM_VALUES = 12
const NUMBER_CODES = /\d=[\w ]+(?:[,;] \d=[\w ]+)+/
const OMISSION_GUIDANCE = 'Shortened to fit. Search a tool name plus an action, for example "hypertask_tasks create", to get every input field of that action.'

const STOP_WORDS = new Set(
  'a an the to for of in on my me i and or with from by at is are it this that how do can please all any every everything manage hypertask'.split(' ')
)

const SYNONYMS: Record<string, string> = {
  task: 'ticket issue card todo',
  project: 'board',
  section: 'column',
  comment: 'note',
  label: 'tag',
  time: 'timer',
  inbox: 'notification',
  member: 'people teammate',
  webhook: 'hook',
  attachment: 'attach',
  blocker: 'blocked blocking dependency',
  create: 'add new make post write',
  update: 'edit change modify set',
  delete: 'remove trash',
  search: 'find lookup',
  list: 'show display see',
  get: 'read fetch',
}

const CANONICAL_WORDS = new Map(
  Object.entries(SYNONYMS).flatMap(([canonical, words]) => words.split(' ').map((word) => [word, canonical] as const))
)

const ACTION_KEYWORDS: Record<string, Record<string, string>> = {
  hypertask_tasks: {
    list: 'overdue due filter queue',
    update: 'priority due title description status label estimate rename complete close done finish',
    tree: 'subtask child parent',
    link: 'blocker relation relate',
    links: 'list blocker relation',
    unlink: 'delete blocker relation',
    versions: 'history',
    assign: 'assignee unassign owner',
    follow: 'remind reminder star',
    waiting_on: 'update wait',
    share: 'public',
  },
  hypertask_comments: { add: 'reply' },
  hypertask_projects: {
    members: 'list user',
    invite_member: 'create user',
    manifest: 'section structure',
    github_repos: 'list repository',
    set_github_repos: 'repository',
  },
  hypertask_inbox: { list: 'get unread', unarchive: 'restore', move_task: 'send' },
  hypertask_webhooks: { configure: 'create update setup' },
  hypertask_attachments: { attach: 'create upload file image' },
  hypertask_agents: { presence: 'active online' },
  hypertask_user_context: {
    get: 'account whoami',
    profile: 'update name photo',
    connections: 'list account oauth',
    features: 'list flag',
  },
  hypertask_pages: { versions: 'history list', create: 'document', get: 'document' },
  hypertask_search: { help: 'doc article', semantic: 'rag' },
  hypertask_time: { start: 'track', log: 'minute create', running: 'list active' },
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

function actionScore(toolName: string, action: string, schema: SchemaNode, tokens: readonly string[]): number {
  const name = searchTokens(action)
  const keywords = searchTokens(ACTION_KEYWORDS[toolName]?.[action] ?? '')
  const parameters = searchTokens(Object.keys(schema.properties ?? {}).join(' '))
  return tokens.reduce((score, token) => {
    if (name.has(token)) return score + WEIGHTS.actionName
    if (keywords.has(token)) return score + WEIGHTS.actionKeyword
    return parameters.has(token) ? score + WEIGHTS.parameter : score
  }, 0)
}

function rankTool(tool: PortableTool, tokens: readonly string[]): RankedTool {
  const schema = (tool.inputSchema ?? jsonSchemaFor(tool.parameters)) as SchemaNode
  const actions = actionSchemas(schema)
  const name = searchTokens(tool.name)
  const description = searchTokens(tool.description.split('\nDo not use when:', 1)[0] ?? '')
  const qualifiers = tokens.filter((token) => !name.has(token))
  const scores = [...actions].map(([action, input]) => ({ action, score: actionScore(tool.name, action, input, qualifiers) }))
  const best = Math.max(0, ...scores.map(({ score }) => score))
  return {
    tool,
    schema,
    actions,
    matchedActions: scores.filter(({ score }) => score === best).map(({ action }) => action),
    score: (tokens.length - qualifiers.length) * WEIGHTS.toolName
      + best
      + tokens.filter((token) => description.has(token)).length * WEIGHTS.description,
  }
}

function rankTools(tools: readonly PortableTool[], query: string, limit: number): RankedTool[] {
  const words = query.trim().toLowerCase().split(/\s+/)
  const named = tools.filter((tool) => words.includes(tool.name))
  const tokens = [...searchTokens(query)]
  return (named.length ? named : tools)
    .map((tool) => rankTool(tool, tokens))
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
