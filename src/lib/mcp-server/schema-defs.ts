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

export function compactListedSchema(schema: JsonNode): JsonNode {
  const compact = withoutRedundantBounds(schema) as JsonNode
  const properties = compact.properties
  if (!isNode(properties) || !isNode(properties.input) || !Array.isArray(properties.input.anyOf)) return compact
  const { anyOf, ...input } = properties.input
  const variants = (anyOf as JsonNode[]).map((variant) => ({
    ...variant,
    properties: (variant.properties ?? {}) as Record<string, JsonNode>,
  }))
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
  return {
    ...compact,
    properties: {
      ...properties,
      input: {
        ...input,
        description: `${input.description} {} fields are defined in input.properties.`,
        properties: shared,
        anyOf: variants.map((variant) => ({
          ...variant,
          properties: Object.fromEntries(Object.entries(variant.properties).map(([name, field]) => [name, ownPart(name, field)])),
        })),
      },
    },
  }
}
