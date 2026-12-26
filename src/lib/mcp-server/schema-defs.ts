import { LISTED_FIELD_TEXT, STRIPPED_LISTED_FIELDS } from './config/descriptions/listed-fields'

export const SHARED_SCHEMA_DEFS = {
  priorityIndex: {
    type: 'integer',
    minimum: 0,
    maximum: 4,
    description: '0=None, 1=Urgent, 2=High, 3=Medium, 4=Low',
  },
  priorityName: {
    type: 'string',
    enum: ['None', 'Urgent', 'High', 'Medium', 'Low'],
  },
  priorityNameRequired: {
    type: 'string',
    enum: ['Urgent', 'High', 'Medium', 'Low'],
  },
  taskStatus: {
    type: 'string',
    enum: ['Normal', 'Archive', 'Deleted'],
  },
  contentType: {
    type: 'string',
    enum: ['markdown', 'html'],
  },
  visibility: {
    type: 'string',
    enum: ['Public', 'Private'],
  },
  sortOrder: {
    type: 'string',
    enum: ['asc', 'desc'],
  },
} as const

const ENUM_REFS: Array<{ values: readonly string[]; ref: string }> = [
  { values: ['None', 'Urgent', 'High', 'Medium', 'Low'], ref: '#/$defs/priorityName' },
  { values: ['Urgent', 'High', 'Medium', 'Low'], ref: '#/$defs/priorityNameRequired' },
  { values: ['Normal', 'Archive', 'Deleted'], ref: '#/$defs/taskStatus' },
  { values: ['markdown', 'html'], ref: '#/$defs/contentType' },
  { values: ['Public', 'Private'], ref: '#/$defs/visibility' },
  { values: ['asc', 'desc'], ref: '#/$defs/sortOrder' },
]

function sameEnum(left: unknown, right: readonly string[]): boolean {
  if (!Array.isArray(left) || left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

export function replaceDuplicatedEnums(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => replaceDuplicatedEnums(item))
  }
  if (!node || typeof node !== 'object') return node

  const record = node as Record<string, unknown>
  if (record.type === 'integer' && record.minimum === 0 && record.maximum === 4) {
    return { $ref: '#/$defs/priorityIndex' }
  }

  const match = ENUM_REFS.find((candidate) => sameEnum(record.enum, candidate.values))
  if (match && record.type === 'string') {
    return { $ref: match.ref }
  }

  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key === '$defs') {
      next[key] = value
      continue
    }
    next[key] = replaceDuplicatedEnums(value)
  }
  return next
}

export function withSharedDefs(schema: Record<string, unknown>): Record<string, unknown> {
  const replaced = replaceDuplicatedEnums(schema) as Record<string, unknown>
  const existing =
    replaced.$defs && typeof replaced.$defs === 'object' && !Array.isArray(replaced.$defs)
      ? (replaced.$defs as Record<string, unknown>)
      : {}
  return {
    ...replaced,
    $defs: {
      ...SHARED_SCHEMA_DEFS,
      ...existing,
    },
  }
}

export const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
} as const

type JsonNode = Record<string, unknown>

const UNDOCUMENTED_FIELD = /^The .+ value for this operation\.$/

const SERVER_ENFORCED_BOUNDS: JsonNode = {
  minLength: 1,
  exclusiveMinimum: 0,
  minimum: Number.MIN_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER,
}

function isNode(value: unknown): value is JsonNode {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function withoutRedundantBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRedundantBounds)
  if (!isNode(value)) return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (key in SERVER_ENFORCED_BOUNDS && child === SERVER_ENFORCED_BOUNDS[key]) return []
    if (key === 'description' && typeof child === 'string' && UNDOCUMENTED_FIELD.test(child)) return []
    if (key === 'required' && Array.isArray(child) && child.length === 0) return []
    if (key === 'pattern' && typeof child === 'string' && typeof value.format === 'string') return []
    return [[key, withoutRedundantBounds(child)]]
  }))
}

function shapeOf(field: JsonNode): JsonNode {
  return Object.fromEntries(Object.entries(field).filter(([key]) => key !== 'description'))
}

function mostCommon(values: unknown[]): unknown {
  const count = (value: unknown) => values.filter((candidate) => candidate === value).length
  return values.reduce((best, value) => (count(value) > count(best) ? value : best), values[0])
}

function sharedField(uses: JsonNode[]): JsonNode | undefined {
  if (uses.length < 2) return undefined
  const [shape, ...others] = uses.map((use) => JSON.stringify(shapeOf(use)))
  const description = mostCommon(uses.map((use) => use.description).filter(Boolean))
  return {
    ...(others.every((other) => other === shape) ? shapeOf(uses[0]) : {}),
    ...(description ? { description } : {}),
  }
}

function withoutSharedText(value: unknown, shared: JsonNode, name = ''): unknown {
  if (Array.isArray(value)) return value.map((child) => withoutSharedText(child, shared, name))
  if (!isNode(value)) return value
  const field = shared[name]
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) =>
    key === 'description' && isNode(field) && field.description === child ? [] : [[key, withoutSharedText(child, shared, key)]],
  ))
}

const SERVER_CHECKED_KEYWORDS = new Set([
  'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'exclusiveMinimum', 'pattern', 'default', 'additionalProperties', 'propertyNames',
])
const LARGEST_LISTED_MAXIMUM = 1_000
const LISTED_INPUT_DESCRIPTION = 'Use the variant titled with the action; anything empty there is in input.properties.'
const LISTS_WITH_FILTER_NAMES_ONLY = new Set(['hypertask_agents', 'hypertask_comments', 'hypertask_labels', 'hypertask_projects', 'hypertask_sections'])
export const LISTED_OUTPUT_SCHEMA = { type: 'object', required: ['data', 'response_format'] }

function listedFieldText(toolName: string, name: string, fallback: unknown): unknown {
  const scoped = `${toolName}.${name}`
  if (scoped in LISTED_FIELD_TEXT) return LISTED_FIELD_TEXT[scoped]
  if (STRIPPED_LISTED_FIELDS.has(scoped)) return ''
  if (name in LISTED_FIELD_TEXT) return LISTED_FIELD_TEXT[name]
  if (STRIPPED_LISTED_FIELDS.has(name)) return ''
  return fallback
}

function mergedUnion(variants: unknown[]): JsonNode | undefined {
  const nodes = variants.filter(isNode)
  const lists = nodes.filter((node) => node.type === 'array')
  const mergeable = nodes.length === variants.length && lists.length <= 1 && nodes.every((node) => (
    typeof node.type === 'string' && Object.keys(node).every((key) => key === 'type' || (key === 'items' && node.type === 'array'))
  ))
  if (!mergeable) return undefined
  const types = [...new Set(nodes.map((node) => node.type))]
  return { type: types.length === 1 ? types[0] : types, ...(lists[0]?.items ? { items: lists[0].items } : {}) }
}

function listedField(toolName: string, name: string, field: JsonNode): JsonNode {
  if (name === 'filter' && isNode(field.properties) && LISTS_WITH_FILTER_NAMES_ONLY.has(toolName)) {
    return { type: 'object', description: `Keys: ${Object.keys(field.properties).join(', ')}.` }
  }
  const { description, ...listed } = listedNode(toolName, field)
  const text = listedFieldText(toolName, name, description)
  return text || Object.keys(listed).length === 0 ? { ...listed, description: text || description } : listed
}

function listedNode(toolName: string, node: JsonNode): JsonNode {
  return Object.fromEntries(Object.entries(node).flatMap(([key, value]): Array<[string, unknown]> => {
    if (SERVER_CHECKED_KEYWORDS.has(key)) return []
    if (key === 'maximum' && Number(value) > LARGEST_LISTED_MAXIMUM) return []
    if (key === 'properties' && isNode(value)) {
      return [[key, Object.fromEntries(Object.entries(value).map(([name, field]) => [name, isNode(field) ? listedField(toolName, name, field) : field]))]]
    }
    if (key === 'items' && isNode(value)) return [[key, listedNode(toolName, value)]]
    if (['anyOf', 'oneOf', 'allOf'].includes(key) && Array.isArray(value)) {
      const variants = value.map((variant) => (isNode(variant) ? listedNode(toolName, variant) : variant))
      const union = key === 'anyOf' ? mergedUnion(variants) : undefined
      return union ? Object.entries(union) : [[key, variants]]
    }
    return [[key, value]]
  }))
}

function mergedByFields(variants: JsonNode[]): JsonNode[] {
  const titles = new Map<string, string[]>()
  for (const { title, ...fields } of variants) {
    const key = JSON.stringify(fields)
    titles.set(key, [...(titles.get(key) ?? []), String(title)])
  }
  return [...titles].map(([fields, names]) => ({ title: names.join('|'), ...JSON.parse(fields) }))
}

export function compactListedSchema(schema: JsonNode, toolName = ''): JsonNode {
  const compact = withoutRedundantBounds(schema) as JsonNode
  const properties = compact.properties
  if (!isNode(properties) || !isNode(properties.input) || !Array.isArray(properties.input.anyOf)) return compact
  const { anyOf, ...input } = properties.input
  const variants = (anyOf as JsonNode[]).map((variant) => {
    const listed = Object.fromEntries(Object.entries(listedNode(toolName, variant)).filter(([key]) => key !== 'type'))
    return { ...listed, properties: (listed.properties ?? {}) as Record<string, JsonNode> }
  })
  const names = new Set(variants.flatMap((variant) => Object.keys(variant.properties)))
  const shared: Record<string, JsonNode> = Object.fromEntries([...names].flatMap((name) => {
    const field = sharedField(variants.flatMap((variant): JsonNode[] => {
      const prop = variant.properties[name]
      return prop ? [prop] : []
    }))
    return field ? [[name, field]] : []
  }))
  const ownPart = (name: string, field: JsonNode) => withoutSharedText(Object.fromEntries(Object.entries(field).filter(
    ([key, value]) => JSON.stringify(shared[name]?.[key]) !== JSON.stringify(value),
  )), shared)
  const callOptions = Object.fromEntries(Object.entries(properties).filter(([name]) => name !== 'action' && name !== 'input').map(
    ([name, option]) => [name, Object.fromEntries(Object.entries(listedNode(toolName, option as JsonNode)).filter(([key]) => key !== 'description'))],
  ))
  return {
    type: compact.type,
    required: compact.required,
    properties: {
      action: Object.fromEntries(Object.entries(properties.action as JsonNode).filter(([key]) => key !== 'description')),
      input: {
        ...input,
        description: LISTED_INPUT_DESCRIPTION,
        properties: shared,
        anyOf: mergedByFields(variants.map(({ properties: fields, ...variant }) => {
          const own = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, ownPart(name, field)]))
          const takesEverySharedField = Object.keys(own).length === names.size && Object.values(own).every((field) => Object.keys(field as JsonNode).length === 0)
          return takesEverySharedField && names.size > 0 ? variant : { ...variant, properties: own }
        })),
      },
      ...callOptions,
    },
  }
}
