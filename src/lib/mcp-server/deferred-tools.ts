import { z } from 'zod'
import { TOOL_ANNOTATIONS } from './tool-annotations'
import {
  DESCRIBE_TOOL_NAME,
  SEARCH_TOOLS_NAME,
  TOOL_SUMMARIES,
  summaryForToolName,
} from './config/tool-summaries'
import { TOOL_OUTPUT_SCHEMA, withSharedDefs } from './schema-defs'
import { frozenJsonSchema } from './jsonSchemaCache'
import { WAITING_ON_ME, WAITING_ON_ME_INTENT } from './search-phrases'
import { NO_MATCH_GUIDANCE, isActionTool, rankTools, unsupportedRequestGuidance } from './code-search'

import type { PortableTool } from './stateless-http'

type CatalogTool = PortableTool

export function firstSentence(text: string): string {
  const paragraph = (text.split(/\n\n/, 1)[0] ?? text).trim()
  const sentence = paragraph.match(/^[^.!?]+[.!?]?/)?.[0]?.trim() ?? paragraph
  return sentence.length <= 100 ? sentence : sentence.slice(0, 99).trimEnd()
}

export function jsonSchemaFor(parameters: z.ZodType): Record<string, unknown> {
  try {
    return frozenJsonSchema(parameters, 'draft-7', () => {
      const schema = z.toJSONSchema(parameters, { target: 'draft-7' }) as Record<string, unknown>
      delete schema.$schema
      return schema
    })
  } catch {
    return { type: 'object', additionalProperties: true }
  }
}

export type ListedTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: PortableTool['annotations']
}

const MINIMAL_INPUT_SCHEMA: Record<string, unknown> = { type: 'object' }

const META_LIST_SCHEMAS: Record<string, Record<string, unknown>> = {
  [SEARCH_TOOLS_NAME]: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'integer' } },
    required: ['query'],
  },
  [DESCRIBE_TOOL_NAME]: {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  },
}

const META_OUTPUT_SCHEMAS: Record<string, Record<string, unknown>> = {
  [SEARCH_TOOLS_NAME]: {
    type: 'object',
    properties: { tools: { type: 'array', items: { type: 'object' } } },
    required: ['tools'],
  },
  [DESCRIBE_TOOL_NAME]: TOOL_OUTPUT_SCHEMA,
}

function deferredDescription(tool: { name: string; description: string }): string {
  return summaryForToolName(tool.name, firstSentence(tool.description))
}

export function listToolsDeferred(tools: readonly CatalogTool[]): ListedTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: deferredDescription(tool),
    inputSchema: META_LIST_SCHEMAS[tool.name] ?? MINIMAL_INPUT_SCHEMA,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  }))
}

export function listMetaTools(tools: readonly CatalogTool[]): ListedTool[] {
  return listToolsDeferred(tools)
    .filter((tool) => tool.name in META_LIST_SCHEMAS)
    .map((tool) => ({
      ...tool,
      outputSchema: META_OUTPUT_SCHEMAS[tool.name],
    }))
}

const SEARCH_STOPWORDS = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'in', 'on', 'my', 'hypertask'])
const SEARCH_SYNONYMS = new Map([
  ['ticket', 'task'],
  ['card', 'task'],
  ['issue', 'task'],
  ['board', 'project'],
  ['column', 'section'],
])
const MAX_QUERY_LENGTH = 200
const SEARCH_WEIGHTS = { namePhrase: 10, nameToken: 4, actionToken: 3, descriptionToken: 1, descriptionPhrase: 1 }

type SearchableTool = Pick<CatalogTool, 'name' | 'description' | 'hidden' | 'inputSchema'>

function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  return word.length > 3 && /[^siu]s$/.test(word) ? word.slice(0, -1) : word
}

function searchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0 && !SEARCH_STOPWORDS.has(word))
    .map(singular)
    .map((word) => SEARCH_SYNONYMS.get(word) ?? word)
}

function actionNames(tool: SearchableTool): string {
  const properties = tool.inputSchema?.properties as Record<string, { enum?: unknown }> | undefined
  const actions = properties?.action?.enum
  return Array.isArray(actions) ? actions.join(' ') : ''
}

function withoutExclusions(description: string): string {
  return description.replace(/^Do not use when:.*$/gm, '')
}

function searchScore(tool: SearchableTool, needle: string, queryTokens: ReadonlySet<string>): number {
  const nameTokens = searchTokens(tool.name)
  const actionTokens = searchTokens(actionNames(tool))
  const description = withoutExclusions(tool.description)
  const descriptionTokens = searchTokens(description)
  const phrase = [...queryTokens].join(' ')
  const nameHasPhrase = tool.name.toLowerCase().includes(needle)
    || (phrase.length > 0 && nameTokens.join(' ').includes(phrase))
  let score = nameHasPhrase ? SEARCH_WEIGHTS.namePhrase : 0
  if (description.toLowerCase().includes(needle)) score += SEARCH_WEIGHTS.descriptionPhrase
  for (const token of queryTokens) {
    if (nameTokens.includes(token)) score += SEARCH_WEIGHTS.nameToken
    if (actionTokens.includes(token)) score += SEARCH_WEIGHTS.actionToken
    if (descriptionTokens.includes(token)) score += SEARCH_WEIGHTS.descriptionToken
  }
  return score
}

function searchByWords(
  tools: readonly SearchableTool[],
  query: string,
  limit: number
): SearchableTool[] {
  const needle = query.replace(WAITING_ON_ME, WAITING_ON_ME_INTENT).trim().toLowerCase()
  const queryTokens = new Set(searchTokens(needle))
  return tools
    .map((tool) => ({
      tool,
      score: searchScore(tool, needle, queryTokens),
      nameLength: searchTokens(tool.name).length,
    }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.nameLength - b.nameLength || a.tool.name.localeCompare(b.tool.name))
    .slice(0, limit)
    .map(({ tool }) => tool)
}

export function searchToolCatalog(
  tools: readonly SearchableTool[],
  query: string,
  limit = 20
): Array<{ name: string; description: string }> {
  const visible = tools.filter((tool) => !tool.hidden)
  const asked = query.slice(0, MAX_QUERY_LENGTH)
  const rowLimit = Math.max(1, Math.min(limit, 50))
  const hasActionTools = visible.some((tool) => tool.inputSchema && isActionTool(tool.name))
  if (hasActionTools && unsupportedRequestGuidance(asked, visible)) return []
  const ranked = hasActionTools ? rankTools(visible, asked, rowLimit).map(({ tool }) => tool) : []
  const partialNames = hasActionTools ? visible.filter(({ name }) => name.includes(asked.trim().toLowerCase())) : visible
  return (ranked.length ? ranked : searchByWords(partialNames, asked, rowLimit))
    .map((tool) => ({ name: tool.name, description: deferredDescription(tool) }))
}

export function describeToolCatalog(
  tools: readonly CatalogTool[],
  name: string
): Record<string, unknown> | null {
  const tool = tools.find((candidate) => candidate.name === name)
  if (!tool) return null
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: withSharedDefs(tool.inputSchema ?? jsonSchemaFor(tool.parameters)),
    outputSchema: { ...(tool.outputSchema ?? TOOL_OUTPUT_SCHEMA) },
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    ...(tool.input_examples?.length ? { input_examples: tool.input_examples } : {}),
  }
}

export function parseStructuredContent(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return undefined
  }
  return undefined
}

const searchParameters = z
  .object({
    query: z.string().describe('Words to match against tool names and descriptions'),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict()

const describeParameters = z
  .object({
    name: z.string().describe('Exact tool name, for example hypertask_list_tasks'),
  })
  .strict()

export function createMetaTools(getCatalog: () => readonly CatalogTool[]): CatalogTool[] {
  const searchTools: CatalogTool = {
    name: SEARCH_TOOLS_NAME,
    description: `${TOOL_SUMMARIES.SEARCH_TOOLS}\n\nUse this when the client loaded only the meta tools. Match on name or description, then call ${DESCRIBE_TOOL_NAME} before the real tool.`,
    parameters: searchParameters,
    annotations: TOOL_ANNOTATIONS[SEARCH_TOOLS_NAME],
    execute: async (args) => {
      const parsed = searchParameters.parse(args)
      const catalog = getCatalog().filter((tool) => !tool.hidden)
      const tools = searchToolCatalog(catalog, parsed.query, parsed.limit)
      const guidance = tools.length ? undefined : unsupportedRequestGuidance(parsed.query.slice(0, MAX_QUERY_LENGTH), catalog) ?? NO_MATCH_GUIDANCE
      return JSON.stringify({ tools, ...(guidance ? { guidance } : {}) })
    },
  }

  const describeTool: CatalogTool = {
    name: DESCRIBE_TOOL_NAME,
    description: `${TOOL_SUMMARIES.DESCRIBE_TOOL}\n\nCall this immediately before tools/call when the client has only the short catalog.`,
    parameters: describeParameters,
    annotations: TOOL_ANNOTATIONS[DESCRIBE_TOOL_NAME],
    execute: async (args) => {
      const parsed = describeParameters.parse(args)
      const described = describeToolCatalog(getCatalog(), parsed.name)
      if (!described) {
        return JSON.stringify({ error: `Unknown tool: ${parsed.name}` })
      }
      return JSON.stringify(described)
    },
  }

  return [searchTools, describeTool]
}

export function withMetaToolsOver(tools: readonly CatalogTool[]): CatalogTool[] {
  const served: CatalogTool[] = []
  const meta = new Map(createMetaTools(() => served).map(({ name, execute }) => [name, execute]))
  served.push(...tools.map((tool) => ({ ...tool, execute: meta.get(tool.name) ?? tool.execute })))
  return served
}

export function toolsForConnect(
  tools: readonly CatalogTool[],
  deferred: boolean
): readonly CatalogTool[] {
  if (!deferred) return tools
  if (tools.some((tool) => tool.name === SEARCH_TOOLS_NAME || tool.name === DESCRIBE_TOOL_NAME)) {
    return tools
  }
  const catalog: CatalogTool[] = [...tools]
  catalog.push(...createMetaTools(() => catalog))
  return catalog
}
