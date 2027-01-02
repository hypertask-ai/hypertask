import { z } from 'zod'
import { CONSOLIDATED_TOOL_DESCRIPTIONS } from './config/consolidated-descriptions'
import parameterDocs from './config/descriptions/parameters.json'
import { hasDataPermission, hasManagementReadPermission, hasManagementWritePermission, type ManagementPermissions } from '@/lib/mcp/managementPermissions'
import type { PortableTool } from './stateless-http'
import { CONSOLIDATED_OUTPUT_SCHEMA, formatToolResponse } from './tool-response'
import { nearestFieldName } from './nearest-field'
import { assertToolProjection, projectToolRows, withSourceFields } from './projectionFields'
import { createMetaTools } from './deferred-tools'
import { annotationsForActions, resolveToolAnnotations } from './tool-annotations'
import type { AgentRole } from '@/lib/mcp/agents/scopes'
import type { AgentId } from '@/lib/ids'
import { runAsAgent } from './utils/actAsAgent'
import { AuthorizationError, ValidationError } from './utils/errors'
import { frozenJsonSchema, memoizeFor } from './jsonSchemaCache'

export type ToolCaller = { managementPermissions?: ManagementPermissions; agent?: boolean; teamScoped?: boolean; agentRole?: AgentRole; actAsAgent?: boolean }
export type CatalogOptions = {
  flatSchema?: boolean
  pageAlias?: boolean
  taskNumberAlias?: boolean
  boardAlias?: boolean
  topLevelInputFields?: boolean
  inputWrapperFields?: boolean
  ticketNumberShapeHint?: boolean
  taskIdTicketReference?: boolean
  renamedFieldHint?: boolean
  nearestFieldHint?: boolean
}
export const CALLER_CATALOG_OPTIONS: Readonly<Required<CatalogOptions>> = {
  flatSchema: true,
  pageAlias: true,
  taskNumberAlias: true,
  boardAlias: true,
  topLevelInputFields: true,
  inputWrapperFields: true,
  ticketNumberShapeHint: true,
  taskIdTicketReference: true,
  renamedFieldHint: true,
  nearestFieldHint: true,
}
type Action = { tool: string; legacy_action?: string; read_only: boolean; permission: string; as_agent?: 'board' | 'owner'; description?: string; field_hints?: Record<string, string> }
type Description = { name: string; does: string; use_when: string; do_not_use_when: string; parameters_and_caveats: string; actions: Record<string, Action>; input_examples: unknown[] }

const AsAgentSchema = z.string().uuid('as_agent must be an agent UUID')

const RENAMED_PARAMETERS: Record<string, string> = {
  viewId: 'view_id', displayName: 'display_name', photoURL: 'photo_url',
  user: 'user_id', userToAdd: 'member_identifier', sectionId: 'section_id',
  assignee: 'assignee_ids', task: 'task_identifier', board: 'project_id',
}

function parametersFor(tool: PortableTool, action: Action): PortableTool['parameters'] {
  return (action.legacy_action && tool.actionParameters?.[action.legacy_action]) || tool.parameters
}

function fieldHint(keys: readonly string[], accepted: readonly string[], action: Action): string {
  const nearest = keys.filter((key) => !action.field_hints?.[key]).map((key) => nearestFieldName(key, accepted)).filter((field): field is string => field !== undefined)
  return [
    ...keys.flatMap((key) => action.field_hints?.[key] ?? []),
    ...(nearest.length ? [`Did you mean ${nearest.join(' or ')}?`] : []),
  ].join(' ')
}

function canCall(action: Action, caller: ToolCaller): boolean {
  if (action.permission === 'agent_data' && (!caller.agent || caller.managementPermissions)) return false
  if (action.permission === 'feedback') return true
  if (caller.agentRole === 'read' && !action.read_only) return false
  const permissions = caller.managementPermissions
  if (caller.teamScoped && ['hypertask_mint_token', 'hypertask_revoke_token', 'hypertask_list_connections'].includes(action.tool)) return false
  if (action.permission.startsWith('management_')) {
    if (caller.agent) return false
    if (!permissions) return true
    return action.permission === 'management_read'
      ? hasManagementReadPermission(permissions)
      : hasManagementWritePermission(permissions)
  }
  if (action.permission === 'human_data' && caller.agent) return false
  return !permissions || hasDataPermission(permissions)
}

function inputSchema(tool: PortableTool, action: Action, boardAlias = false, actAsAgent = false): Record<string, unknown> {
  const asAgent = actAsAgent && Boolean(action.as_agent)
  const schema = frozenJsonSchema(parametersFor(tool, action), `input:${Boolean(action.legacy_action)}:${boardAlias}:${asAgent}`, () => buildInputSchema(tool, action, boardAlias, asAgent))
  return action.description ? { ...schema, description: action.description } : schema
}

function buildInputSchema(tool: PortableTool, action: Action, boardAlias: boolean, asAgent: boolean): Record<string, unknown> {
  const schema = z.toJSONSchema(parametersFor(tool, action), { target: 'draft-7', unrepresentable: 'any', io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  const properties = schema.properties as Record<string, unknown>
  schema.properties = Object.fromEntries(Object.entries(properties).filter(([key]) => key !== 'action' || !action.legacy_action).map(([key, value]) => [RENAMED_PARAMETERS[key] ?? key, value]))
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((key) => key !== 'action' || !action.legacy_action).map((key) => RENAMED_PARAMETERS[String(key)] ?? key)
  if (asAgent) (schema.properties as Record<string, unknown>).as_agent = { type: 'string', format: 'uuid' }
  function document(value: unknown) {
    if (!value || typeof value !== 'object') return
    const node = value as Record<string, unknown>
    if (typeof node.description === 'string') node.description = node.description.replace(/\u2014/g, ';')
    if (node.properties) {
      for (const [key, child] of Object.entries(node.properties as Record<string, Record<string, unknown>>)) {
        child.description ??= (parameterDocs as Record<string, string>)[key] ?? `The ${key.replace(/_/g, ' ')} value for this operation.`
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(document)
      else document(child)
    }
  }
  document(schema)
  const inputProperties = schema.properties as Record<string, unknown>
  if (boardAlias && inputProperties.project_id) {
    inputProperties.board_id = { ...(inputProperties.project_id as Record<string, unknown>), description: 'Alias for project_id.' }
    if (Array.isArray(schema.required) && schema.required.includes('project_id')) {
      schema.required = schema.required.filter((key) => key !== 'project_id')
      schema.anyOf = [{ required: ['project_id'] }, { required: ['board_id'] }]
    }
  }
  return schema
}

const TOP_LEVEL_FIELDS = new Set(['action', 'input', 'response_format', 'limit', 'offset', 'page'])
const DEFAULT_READ_LIMIT = 20
const MAX_READ_LIMIT = 50
const CALL_WRAPPER_FIELDS = ['response_format', 'limit', 'offset', 'page']

type PlacementOptions = Required<Pick<CatalogOptions, 'topLevelInputFields' | 'inputWrapperFields' | 'taskIdTicketReference' | 'pageAlias'>>

function placementConflict(key: string): z.ZodError {
  return new z.ZodError([{ code: 'custom', path: ['input', key], message: `Pass ${key} inside input or at the top level, not both with different values.` }])
}

const TICKET_REFERENCE = /^[A-Z0-9]{2,}-\d+$/i

function ticketReferenceFromTaskId(value: unknown): string | string[] | undefined {
  const reference = (entry: unknown) => typeof entry === 'string' && TICKET_REFERENCE.test(entry.trim()) ? entry.trim().toUpperCase() : undefined
  if (Array.isArray(value)) {
    const references = value.map(reference)
    return references.length && references.every((entry): entry is string => entry !== undefined) ? references : undefined
  }
  return reference(value)
}

function normalizeInputPlacement(
  raw: unknown,
  actions: Record<string, Action>,
  byName: Map<string, PortableTool>,
  legacyShape: Record<string, unknown>,
  options: PlacementOptions,
): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const requested = (raw as Record<string, unknown>).action
  const action = typeof requested === 'string' ? actions[requested] : undefined
  const tool = action ? byName.get(action.tool) : undefined
  if (!action || !tool) return raw
  const { shape } = parametersFor(tool, action)
  const rawFields = raw as Record<string, unknown>
  const nested = rawFields.input
  if (nested !== undefined && (typeof nested !== 'object' || nested === null || Array.isArray(nested))) return raw
  const input = { ...(nested as Record<string, unknown> | undefined) }
  const documented = new Set(Object.keys(shape).map((field) => RENAMED_PARAMETERS[field] ?? field))
  const placed = { ...rawFields }
  if (options.topLevelInputFields) {
    for (const [key, value] of Object.entries(rawFields)) {
      if (TOP_LEVEL_FIELDS.has(key) || key in legacyShape || !documented.has(key)) continue
      if (input[key] !== undefined && JSON.stringify(input[key]) !== JSON.stringify(value)) throw placementConflict(key)
      input[key] = value
      delete placed[key]
    }
  }
  if (options.inputWrapperFields) {
    for (const key of CALL_WRAPPER_FIELDS) {
      if (input[key] === undefined || documented.has(key) || (key === 'page' && !options.pageAlias)) continue
      if (placed[key] !== undefined && JSON.stringify(placed[key]) !== JSON.stringify(input[key])) throw placementConflict(key)
      placed[key] = input[key]
      delete input[key]
    }
  }
  if (options.taskIdTicketReference && documented.has('task_id') && documented.has('ticket_number') && input.task_id !== undefined) {
    let reference = ticketReferenceFromTaskId(input.task_id)
    if (Array.isArray(reference) && !z.safeParse(shape.ticket_number, reference).success) {
      reference = reference.length === 1 ? reference[0] : undefined
    }
    if (reference !== undefined) {
      if (input.ticket_number !== undefined && JSON.stringify(input.ticket_number) !== JSON.stringify(reference)) throw placementConflict('task_id')
      input.ticket_number = reference
      delete input.task_id
    }
  }
  placed.input = input
  return placed
}

function ticketIdentity(value: unknown): { prefix: string; number: string } {
  const identity = String(value).toLowerCase().trim()
  const match = identity.match(/^([a-z]+)-?0*(\d+)$/) ?? identity.match(/^(?:([a-z][a-z0-9]*)-)?0*(\d+)$/)
  return { prefix: match?.[1] ?? '', number: match?.[2] ?? identity }
}

function legacyArguments(input: Record<string, unknown>, action: Action, tool: PortableTool, taskNumberAlias = false): Record<string, unknown> {
  const { shape } = parametersFor(tool, action)
  const args = Object.fromEntries(Object.entries(input).map(([key, value]) => {
    const original = Object.keys(shape).find((field) => RENAMED_PARAMETERS[field] === key) ?? key
    return [original, value]
  }))
  if (taskNumberAlias && 'ticket_number' in shape && 'task_number' in args) {
    const alias = args.task_number
    delete args.task_number
    if (args.ticket_number === undefined) args.ticket_number = alias
    else {
      const ticket = ticketIdentity(args.ticket_number)
      const task = ticketIdentity(alias)
      if (ticket.number !== task.number || (ticket.prefix && task.prefix && ticket.prefix !== task.prefix)) throw new z.ZodError([{ code: 'custom', path: ['input', 'task_number'], message: `Pass either ticket_number or task_number, not both with different values: '${args.ticket_number}' and '${alias}'.` }])
    }
  }
  if (action.legacy_action) args.action = action.legacy_action
  return args
}

export function selectMcpTools(
  legacyTools: readonly PortableTool[],
  enabled: boolean,
  caller: ToolCaller = {},
  options: CatalogOptions = {},
): readonly PortableTool[] {
  const {
    flatSchema = false, pageAlias = false, taskNumberAlias = false, boardAlias = false,
    topLevelInputFields = false, inputWrapperFields = false, ticketNumberShapeHint = false,
    taskIdTicketReference = false, renamedFieldHint = false, nearestFieldHint = false,
  } = options
  if (!enabled) {
    return legacyTools.flatMap((tool) => {
      const actions = (CONSOLIDATED_TOOL_DESCRIPTIONS as Description[]).flatMap((definition) => Object.values(definition.actions)).filter((action) => action.tool === tool.name)
      const allowed = actions.filter((action) => canCall(action, caller))
      if (!allowed.length) return []
      const names = allowed.map((action) => action.legacy_action).filter((name): name is string => Boolean(name))
      const restricted = allowed.length !== actions.length
      return [{
        ...tool,
        annotations: annotationsForActions(allowed),
        ...(restricted && names.length ? { parameters: tool.parameters.extend({ action: z.enum(names as [string, ...string[]]) }) } : {}),
        execute: async (raw: unknown, token: string, invocation?: Parameters<PortableTool['execute']>[2]) => {
          const requested = (raw as Record<string, unknown>)?.action
          const action = actions.find((candidate) => candidate.legacy_action === requested) ?? actions[0]
          if (!canCall(action, caller)) throw new AuthorizationError('This action is not allowed by this credential. Reconnect with the required scope or a human account.')
          return tool.execute(raw, token, invocation)
        },
      }]
    })
  }
  const byName = new Map(legacyTools.map((tool) => [tool.name, tool]))
  const definitions = CONSOLIDATED_TOOL_DESCRIPTIONS as Description[]
  const dispatch = async (action: Action, input: unknown, token: string, invocation?: Parameters<PortableTool['execute']>[2]) => {
    if (!canCall(action, caller)) throw new AuthorizationError('This action is not allowed by this credential. Reconnect with the required scope or a human account.')
    const tool = byName.get(action.tool)
    if (!tool) throw new ValidationError('This action is unavailable. Refresh the tool catalog before retrying.')
    if (!action.read_only) return tool.execute(input, token, invocation)
    assertToolProjection(tool.name, input)
    return tool.execute(withSourceFields(tool.name, input), token, invocation)
  }
  const catalog: PortableTool[] = definitions.flatMap((definition) => {
    const actions = Object.fromEntries(Object.entries(definition.actions).filter(([, action]) => byName.has(action.tool) && canCall(action, caller)))
    const names = Object.keys(actions)
    const boardAliasEnabled = boardAlias && (definition.name === 'hypertask_tasks' || definition.name === 'hypertask_comments')
    if (!names.length) return []
    const sameNameLegacy = byName.get(definition.name)
    const legacyShape = sameNameLegacy ? Object.fromEntries(Object.entries(sameNameLegacy.parameters.shape).filter(([key]) => key !== 'action').map(([key, schema]) => [key, z.optional(schema as z.ZodType)])) : {}
    const parameters = memoizeFor(sameNameLegacy?.parameters ?? definition, `parameters:${definition.name}:${names.join(',')}:${pageAlias}`, () => z.object({
      ...legacyShape,
      action: (definition.name === 'hypertask_report_feedback' ? z.enum(names as [string, ...string[]]).default('report') : z.enum(names as [string, ...string[]])).describe('Operation to perform.'),
      input: z.record(z.string(), z.unknown()).default({}).describe('Action fields.'),
      response_format: z.enum(['concise', 'detailed']).default('concise').describe('detailed returns full fields on reads.'),
      limit: z.number().int().min(1).max(MAX_READ_LIMIT).optional().meta({ description: 'Maximum rows per read.', default: DEFAULT_READ_LIMIT }),
      offset: z.number().int().min(0).default(0).describe('Rows to skip; prefer an input cursor.'),
      ...(pageAlias ? { page: z.number().int().min(1).optional().describe('1-based page number; not with offset.') } : {}),
    }).strict())
    const baseSchema = frozenJsonSchema(parameters, 'base', () => {
      const schema = z.toJSONSchema(parameters, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
      delete schema.$schema
      const properties = schema.properties as Record<string, unknown>
      for (const key of Object.keys(legacyShape)) delete properties[key]
      return schema
    })
    const properties = baseSchema.properties as Record<string, Record<string, unknown>>
    const schema = flatSchema ? {
      ...baseSchema,
      required: ['action'],
      properties: {
        ...properties,
        input: {
          type: 'object',
          description: 'Fields depend on action; use the variant whose title is the action.',
          anyOf: names.map((name) => ({ title: name, ...inputSchema(byName.get(actions[name].tool)!, actions[name], boardAliasEnabled, caller.actAsAgent === true) })),
        },
      },
    } : {
      ...baseSchema,
      oneOf: names.map((name) => {
        const input = inputSchema(byName.get(actions[name].tool)!, actions[name], boardAliasEnabled, caller.actAsAgent === true)
        return {
          properties: { action: { const: name }, input },
          required: (Array.isArray(input.required) && input.required.length) || input.anyOf ? ['action', 'input'] : ['action'],
        }
      }),
    }
    return [{
      name: definition.name,
      description: `Does: ${definition.does}\nUse when: ${definition.use_when}\nDo not use when: ${definition.do_not_use_when}\nParameters and caveats: ${definition.parameters_and_caveats}${boardAliasEnabled ? ' board_id is an alias for project_id.' : ''}`,
      parameters,
      inputSchema: schema,
      annotations: resolveToolAnnotations(definition.name, names),
      outputSchema: CONSOLIDATED_OUTPUT_SCHEMA,
      input_examples: definition.input_examples.filter((example) => names.includes((example as { action: string }).action)),
      ...(topLevelInputFields || inputWrapperFields || taskIdTicketReference ? {
        normalizeArguments: (raw: unknown) => normalizeInputPlacement(raw, actions, byName, legacyShape, { topLevelInputFields, inputWrapperFields, taskIdTicketReference, pageAlias }),
      } : {}),
      ...(renamedFieldHint ? { documentedFields: [...new Set([...Object.keys(parameters.shape), ...names.flatMap((name) => Object.keys(byName.get(actions[name].tool)!.parameters.shape)).map((field) => RENAMED_PARAMETERS[field] ?? field)])] } : {}),
      ...(ticketNumberShapeHint || renamedFieldHint || nearestFieldHint ? {
        errorHints: {
          ...(ticketNumberShapeHint ? { ticketNumberShape: true } : {}),
          ...(renamedFieldHint ? { renamedField: true } : {}),
          ...(nearestFieldHint ? { nearestField: true } : {}),
        },
      } : {}),
      execute: async (raw: unknown, token: string, invocation?: Parameters<PortableTool['execute']>[2]) => {
        const rawArgs = (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
        const args = parameters.parse(raw)
        const action = actions[args.action]
        const tool = byName.get(action.tool)!
        const oldArgs = rawArgs
        const oldInput = Object.fromEntries(Object.keys(legacyShape).filter((key) => oldArgs[key] !== undefined).map((key) => [key, oldArgs[key]]))
        const { as_agent: requestedAgent, ...actionInput } = args.input
        if (requestedAgent !== undefined && !(caller.actAsAgent && action.as_agent)) {
          throw new ValidationError(`as_agent is not supported on ${definition.name} ${args.action}; send the call without as_agent.`, { code: 'invalid_value', field: 'input.as_agent' })
        }
        const input = { ...oldInput, ...legacyArguments(actionInput, action, tool, taskNumberAlias) }
        const actionParameters = (action.legacy_action && tool.checkedActionParameters?.[action.legacy_action]) || parametersFor(tool, action)
        const { shape } = actionParameters
        const documentedFields = Object.keys(shape).map((field) => RENAMED_PARAMETERS[field] ?? field)
        const supportsOffset = 'offset' in shape
        const supportsLimit = 'limit' in shape
        const supportsCursor = 'cursor' in shape
        const inputIssues = (error: z.ZodError) => Object.assign(
          new z.ZodError(error.issues.map((issue) => {
            const hint = nearestFieldHint && issue.code === 'unrecognized_keys' ? fieldHint(issue.keys, documentedFields, action) : ''
            return {
              ...issue,
              path: ['input', ...issue.path.map((field) => RENAMED_PARAMETERS[String(field)] ?? field)],
              ...(hint ? { fieldHint: hint } : {}),
            }
          })),
          { documentedFields },
        )
        const requestedPage = pageAlias && typeof args.page === 'number' ? args.page : undefined
        if (requestedPage !== undefined && input.cursor !== undefined) {
          throw new z.ZodError([{ code: 'custom', path: ['page'], message: 'Pass either page or cursor, not both.' }])
        }
        const cursorPaginated = supportsCursor && Boolean(input.cursor)
        let readLimit = args.limit ?? DEFAULT_READ_LIMIT
        let maximum: number | undefined
        let endpointCap: number | undefined
        try {
          if (boardAliasEnabled && 'board_id' in input) {
            if (input.project_id !== undefined && Number(input.board_id) !== Number(input.project_id)) {
              throw new z.ZodError([{ code: 'custom', path: ['board_id'], message: 'board_id and project_id must identify the same board when both are provided.' }])
            }
            if (input.project_id === undefined) input.project_id = input.board_id
            delete input.board_id
          }
          if (action.read_only && supportsLimit) {
            const requestedLimit = input.limit === undefined ? readLimit : Number(z.object({ limit: shape.limit }).parse({ limit: input.limit }).limit)
            const limitSchema = frozenJsonSchema(shape.limit, 'limit', () => z.toJSONSchema(shape.limit, { unrepresentable: 'any', io: 'input' }) as { maximum?: number })
            maximum = limitSchema.maximum ?? 50
            readLimit = Math.min(requestedLimit, args.limit ?? MAX_READ_LIMIT, maximum)
          }
        } catch (error) {
          if (error instanceof z.ZodError) throw inputIssues(error)
          throw error
        }
        const topLevelOffset = Number(args.offset)
        const suppliedOffset = input.offset === undefined ? topLevelOffset : Number(input.offset)
        const pageOffset = requestedPage === undefined ? undefined : (requestedPage - 1) * readLimit
        const offsets = input.offset === undefined ? [topLevelOffset] : [topLevelOffset, suppliedOffset]
        if (pageOffset !== undefined && offsets.some((offset) => offset !== 0 && offset !== pageOffset)) {
          throw new z.ZodError([{ code: 'custom', path: ['page'], message: 'Pass either page or offset, not both.' }])
        }
        try {
          const offset = cursorPaginated ? 0 : pageOffset ?? suppliedOffset
          if (maximum !== undefined) {
            const prefix = supportsOffset || cursorPaginated ? 0 : offset
            const lookahead = !supportsOffset && !supportsCursor ? 1 : 0
            input.limit = Math.min(readLimit + prefix + lookahead, maximum)
            if (lookahead) endpointCap = maximum
          }
          if (action.read_only && supportsOffset) input.offset = offset
          const validated = actionParameters.parse(input)
          const run = () => dispatch(action, validated, token, invocation)
          const text = requestedAgent === undefined ? await run() : await runAsAgent(token, {
            agentId: AsAgentSchema.parse(requestedAgent) as AgentId,
            input: validated,
            write: !action.read_only,
            requireBoard: action.as_agent === 'board',
          }, run)
          return formatToolResponse(text, args.response_format, action.read_only, readLimit, offset, supportsOffset || cursorPaginated, endpointCap, (data) => projectToolRows(tool.name, validated, data))
        } catch (error) {
          if (error instanceof z.ZodError) throw inputIssues(error)
          throw error
        }
      },
    }]
  })
  for (const tool of legacyTools) {
    if (catalog.some((entry) => entry.name === tool.name)) continue
    const actions = definitions.flatMap((definition) => Object.values(definition.actions)).filter((action) => action.tool === tool.name)
    const allowed = actions.filter((action) => canCall(action, caller))
    if (!allowed.length) continue
    const names = allowed.map((action) => action.legacy_action).filter((name): name is string => Boolean(name))
    if (!actions.length) throw new Error(`Legacy tool ${tool.name} is missing from the consolidated catalog`)
    catalog.push({
      ...tool,
      hidden: true,
      annotations: annotationsForActions(allowed),
      ...(allowed.length !== actions.length && names.length ? { parameters: tool.parameters.extend({ action: z.enum(names as [string, ...string[]]) }) } : {}),
      outputSchema: { type: 'object', additionalProperties: true },
      execute: async (raw, token, invocation) => {
        const requested = (raw as Record<string, unknown>)?.action
        const action = actions.find((candidate) => candidate.legacy_action === requested) ?? actions[0]
        return dispatch(action, raw, token, invocation)
      },
    })
  }
  catalog.push(...createMetaTools(() => catalog).map((tool) => ({
    ...tool, hidden: true, outputSchema: { type: 'object', additionalProperties: true },
  })))
  return catalog
}
