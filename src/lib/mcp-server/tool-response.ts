import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { PortableTool } from './stateless-http'

export const CONSOLIDATED_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    data: {},
    response_format: { type: 'string' },
    pagination: { type: 'object' },
  },
  required: ['data', 'response_format'],
} as const

const SAFE_AUTHORIZATION_MESSAGES = new Set([
  'Only the board owner or a project admin can add members',
  'Agent not found or you do not own this agent',
  'This agent belongs to another team',
  'This agent is not a member of this board. Ask the board owner to add it.',
  ...['read', 'write', 'admin'].flatMap((role) =>
    ['read', 'write', 'admin'].map((required) =>
      `This agent's role ('${role}') does not permit this action; requires '${required}' or higher.`,
    ),
  ),
])

const SAFE_AUTHORIZATION_PATTERNS = [
  /^This agent is not a member of this board\. Request access with the hypertask_request_board_access tool \(project_id \d+\);/,
  /^Ask a member of board \d+ to run: hypertask project invite \d+ --user \S+$/,
  /^Ask a member of the board to run: hypertask project invite <board> --user \S+$/,
]

export type ErrorHints = { ticketNumberShape?: boolean; renamedField?: boolean; nearestField?: boolean; fields?: readonly string[]; toolFields?: readonly string[]; inputFields?: readonly string[] }

function acceptedFields(path: readonly PropertyKey[], hints: ErrorHints): string {
  const isInput = path.length === 1 && path[0] === 'input'
  const names = isInput ? hints.inputFields?.filter((name) => name !== 'action') : path.length === 0 ? hints.toolFields : undefined
  return names?.length ? ` Accepted fields: ${names.join(', ')}.` : ''
}

const GENERIC_REFUSAL = /^(?:validation error|invalid request|invalid parameters|bad request|request is invalid)$/i

export function actionableToolError(error: unknown, hints: ErrorHints = {}): string {
  if (error instanceof z.ZodError) {
    return error.issues.slice(0, 4).map((issue) => {
      const field = issue.path.join('.') || 'input'
      if (/project_id (?:is required|must be provided).*unique_index|unique_index.*(?:requires|must).*project_id/.test(issue.message)) {
        return 'project_id is required when unique_index is given; pass the project id or use ticket_number.'
      }
      const ticketNumberHint = hints.ticketNumberShape && /(?:^|\.)(?:source_|target_)?ticket_number(?:\.\d+)?$/.test(field)
        ? ` Pass ${field.replace(/\.\d+$/, '')} as a string like "HTPR-7914"; for a numeric id use task_id, or unique_index together with project_id.`
        : ''
      if (issue.code === 'unrecognized_keys') {
        const boardHint = issue.keys.some((key) => ['board_id', 'boardId', 'board'].includes(key))
          ? ' This tool calls the board field project_id.'
          : ''
        const renamed = hints.renamedField && (issue.path.length === 0 || (issue.path.length === 1 && issue.path[0] === 'input'))
          ? issue.keys
              .map((key) => ({ key, snake: key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase() }))
              .filter(({ key, snake }) => snake !== key && hints.fields?.includes(snake))
              .map(({ key, snake }) => ` Use ${snake} instead of ${key}.`)
          : []
        const fieldHint = hints.nearestField && 'fieldHint' in issue ? issue.fieldHint : undefined
        return `Remove unsupported fields ${issue.keys.join(', ')} from ${field}; use only fields documented for this action.${boardHint}${renamed.join('')}${typeof fieldHint === 'string' && fieldHint.trim() ? ` ${fieldHint}` : ''}${acceptedFields(issue.path, hints)}`
      }
      if (field === 'input.user_id.user_ids.agent_id.assign_self') {
        return issue.message.replace(/\.$/, '')
      }
      if (ticketNumberHint) return `Change ${field}: ${issue.message.replace(/[.!]$/, '')}.${ticketNumberHint}`
      return `Change ${field}: ${issue.message.replace(/[.!]$/, '')}. Pass a value matching this action's input schema.`
    }).join(' ')
  }
  const detail = error as { code?: number; httpStatus?: number; message?: string }
  if (detail?.code === -32003) {
    const hint = 'Access denied. Use a credential with the required scope and confirm membership in the target board.'
    const message = detail.message ?? ''
    return SAFE_AUTHORIZATION_MESSAGES.has(message) || SAFE_AUTHORIZATION_PATTERNS.some((pattern) => pattern.test(message))
      ? `${message.replace(/[.!]$/, '')}. ${hint}`
      : hint
  }
  if (detail?.code === -32001 || /missing.*token/i.test(detail?.message ?? '')) {
    return 'Authentication failed. Reconnect the MCP connector and retry with a valid bearer token.'
  }
  if (detail?.code === -32004) {
    const hint = 'Check the identifier with a targeted list or search using the same credential.'
    const reason = redactModelFacingMessage(detail?.message ?? '')
    if (reason && !/^Resource not found\.?$/i.test(reason)) return `${reason.replace(/[.!]$/, '')}. ${hint}`
    return `Resource not found. ${hint}`
  }
  if (detail?.httpStatus === 429) {
    return 'Rate limit reached. Wait for the retry interval, then make fewer and more targeted calls.'
  }
  if (detail?.code === -32603 || /stack|prisma|sql|exception|internal|fetch failed/i.test(detail?.message ?? '')) {
    return 'The service could not complete this action. Retry a read later; before retrying a write, check whether it already succeeded.'
  }
  const message = (detail?.message ?? '').replace(/^Error:\s*/i, '').trim()
  const refusal = (error as { details?: { field?: unknown; code?: unknown; allowed_values?: unknown } } | null)?.details
  const refusalField = typeof refusal?.field === 'string' && refusal.field ? refusal.field : undefined
  if (refusalField && (!message || GENERIC_REFUSAL.test(message.replace(/[.!]$/, '')))) {
    const reason = typeof refusal?.code === 'string' && refusal.code
      ? refusal.code.replace(/_/g, ' ')
      : 'the value was not accepted'
    const allowed = Array.isArray(refusal?.allowed_values) && refusal.allowed_values.length > 0
      ? ` Allowed values: ${refusal.allowed_values.join(', ')}.`
      : ''
    return `Change ${refusalField}: ${reason}.${allowed} Fix that field and retry the same call.`
  }
  if (!message) return 'The tool could not complete this action. Check the action and its required input fields, then retry.'
  const safe = redactModelFacingMessage(message)
  if (/unique_index.*project_id|project_id.*unique_index/.test(safe)) {
    return 'project_id is required when unique_index is given; pass the project id or use ticket_number.'
  }
  return `${safe.replace(/[.!]$/, '')}. Check the action's required parameters and permissions before retrying.`
}

export function redactModelFacingMessage(raw: string): string {
  const message = raw.replace(/^Error:\s*/i, '').trim()
  return message.replace(/(?:Bearer\s+\S+|\b(?:htmk_|htk_)[\w-]+|\beyJ[\w.-]+)/gi, '[redacted]').slice(0, 600)
}

export function toolErrorResult(error: unknown, hints: ErrorHints = {}): CallToolResult {
  return { content: [{ type: 'text', text: actionableToolError(error, hints) }], isError: true }
}

export async function executeToolResult(
  tool: PortableTool,
  args: unknown,
  token: string,
  invocation?: Parameters<PortableTool['execute']>[2],
): Promise<CallToolResult> {
  try {
    const parsed = tool.parameters.parse(tool.normalizeArguments ? tool.normalizeArguments(args) : args)
    const text = await tool.execute(parsed, token, invocation)
    if (/^Error:/i.test(text)) return toolErrorResult(new Error(text), tool.errorHints)
    let structured: Record<string, unknown> | undefined
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      console.warn('[mcp-tool-response] result is not JSON', error instanceof Error ? error.name : 'unknown')
    }
    if (value && typeof value === 'object') {
      structured = Array.isArray(value) ? { items: value } : value as Record<string, unknown>
      const failure = structured.data && typeof structured.data === 'object' ? structured.data as Record<string, unknown> : structured
      if (failure.success === false || failure.error) {
        const result = toolErrorResult(new Error(typeof failure.error === 'string' ? failure.error : String(failure.message ?? 'The action failed')))
        if (Array.isArray(failure.attachments) || failure.task) {
          const receipt = Object.fromEntries(['success', 'task', 'attachments', 'attachment_status', 'cleanup_confirmed'].filter((key) => key in failure).map((key) => [key, failure[key]]))
          receipt.error = (result.content[0] as { text: string }).text
          if (failure.retry_note) receipt.retry_note = actionableToolError(new Error(String(failure.retry_note)))
          if (Array.isArray(failure.failed_files)) receipt.failed_files = failure.failed_files.map((file) => ({ index: file?.index, filename: file?.filename, error: actionableToolError(new Error(String(file?.error ?? 'Attachment upload failed'))) }))
          const output = structured === failure ? receipt : { ...structured, data: receipt }
          return { ...result, ...(tool.outputSchema ? { structuredContent: output } : {}), content: [...result.content, { type: 'text', text: JSON.stringify(output) }] }
        }
        return result
      }
    }
    return {
      content: [{ type: 'text', text }],
      ...(tool.outputSchema && structured ? { structuredContent: structured } : {}),
    }
  } catch (error) {
    const toolResult = (error as { toolResult?: CallToolResult } | null)?.toolResult
    if (toolResult) return toolResult
    const documentedFields = (error as { documentedFields?: string[] } | null)?.documentedFields
    const toolFields = Object.keys(tool.parameters.shape)
    return toolErrorResult(error, { ...tool.errorHints, fields: documentedFields ?? tool.documentedFields ?? toolFields, toolFields, inputFields: documentedFields })
  }
}

function conciseValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(conciseValue)
  if (!value || typeof value !== 'object') return value
  const row = value as Record<string, unknown>
  if (typeof row.key === 'string' && row.available === true && typeof row.description === 'string') {
    return { key: row.key, name: row.name, description: row.description, shippedOn: row.shippedOn, available: true, url: row.url }
  }
  if ('content' in row && (row.type === 'task' || row.type === 'comment')) {
    return { type: row.type, task_id: row.taskId, comment_id: row.commentId, project_id: row.projectId, ticket: row.ticketNumber, title: row.title, text: row.content, updated_at: row.updatedAt, created_at: row.createdAt }
  }
  if (typeof row.content === 'string' && typeof row.url === 'string') {
    return { title: row.title, url: row.url, text: row.content.slice(0, 2000), ...(row.content.length > 2000 ? { truncated: true, guidance: 'Use response_format=detailed to read the full document.' } : {}) }
  }
  if (row.ticketNumber || row.ticket_number || ('title' in row && ('section' in row || 'boardId' in row))) {
    return {
      id: row.id ?? row.taskId ?? null,
      ticket: row.ticketNumber ?? row.ticket_number ?? null,
      title: row.title ?? null,
      status: row.section ?? row.status ?? null,
      assignee: row.assignees ?? row.assignee ?? (row.assigneeCount !== undefined ? { count: row.assigneeCount } : []),
      due: row.dueDate ?? row.due_date ?? null,
      ...Object.fromEntries(['children', 'sub_tasks', 'relationType', 'direction', 'skill_context', 'agentActivities'].filter((key) => key in row).map((key) => [key, conciseValue(row[key])])),
    }
  }
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(row)) {
    if (['description', 'descriptionJson', 'content', 'body_html', 'link', 'photoURL', 'sectionId', 'boardId', 'createdBy', 'permanentlyDeleteAt'].includes(key)) continue
    result[key] = conciseValue(item)
  }
  return result
}

const CONCISE_DESCRIPTION_LENGTH = 2000

function singleTaskDescription(source: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!source || !Array.isArray(source.tasks) || source.tasks.length !== 1) return null
  if (Object.keys(source).some((key) => key !== 'success' && key !== 'tasks')) return null
  const description: unknown = source.tasks[0]?.description
  if (typeof description !== 'string') return null
  return {
    description: description.slice(0, CONCISE_DESCRIPTION_LENGTH),
    ...(description.length > CONCISE_DESCRIPTION_LENGTH ? {
      description_truncated: `Showing ${CONCISE_DESCRIPTION_LENGTH} of ${description.length} characters. Use response_format=detailed to read the full description.`,
    } : {}),
  }
}

const RESOURCE_COLLECTION_KEYS = new Set([
  'features', 'items', 'tasks', 'projects', 'boards', 'sections', 'columns', 'members', 'labels', 'customFields',
  'views', 'pages', 'subPages', 'versions', 'skills', 'agents', 'connections', 'comments',
  'documents', 'articles', 'related', 'relatedTasks', 'relations', 'subtasks', 'sub_tasks', 'children',
  'assignees', 'attachments', 'timers', 'entries', 'reports', 'decision_requests', 'drafts',
  'blockers', 'notifications', 'user_notifications', 'agent_notifications', 'agent_invocations', 'users',
])

export function formatToolResponse(
  text: string,
  format: 'concise' | 'detailed',
  readOnly: boolean,
  limit: number,
  offset: number,
  serverPaginated: boolean,
  endpointCap?: number,
  project?: (data: unknown) => { rows: Record<string, unknown>; envelope: Record<string, unknown> } | null,
): string {
  if (/^Error:/i.test(text)) throw new Error(text)
  let data: unknown
  try { data = JSON.parse(text) } catch { data = { message: text } }
  const original = data as Record<string, unknown> | null
  let hasMore = false
  let truncated = false
  let capReached = false
  let returnedRows = 0
  function bound(value: unknown, depth = 0, collection = true): unknown {
    if (Array.isArray(value)) {
      if (!collection) return value
      const start = depth <= 1 && !serverPaginated ? offset : 0
      const rows = value.slice(start, start + limit)
      if (value.length > start + limit) {
        if (depth <= 1) hasMore = true
        truncated = true
      }
      if (depth <= 1) {
        returnedRows = Math.max(returnedRows, rows.length)
        if (endpointCap !== undefined && value.length >= endpointCap) {
          capReached = true
          truncated = true
        }
      }
      return rows.map((row) => bound(row, depth + 1, false))
    }
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      key === 'content' || key === 'descriptionJson' || (key === 'features' && Array.isArray(item) && item.length <= 300)
        ? item : bound(item, depth + 1, RESOURCE_COLLECTION_KEYS.has(key)),
    ]))
  }
  if (readOnly) data = bound(data)
  const projected = readOnly ? project?.(data) : null
  if (projected) data = projected.envelope
  if (readOnly && format === 'concise') {
    data = conciseValue(data)
    const description = serverPaginated || projected ? null : singleTaskDescription(original)
    if (description) data = { ...(data as Record<string, unknown>), tasks: (data as { tasks: Record<string, unknown>[] }).tasks.map((task) => ({ ...task, ...description })) }
  }
  if (projected) data = { ...(data as Record<string, unknown>), ...projected.rows }
  const nextCursor = original?.nextCursor ?? original?.next_cursor
  hasMore ||= original?.has_more === true || Boolean(nextCursor)
  return JSON.stringify({
    data,
    response_format: readOnly ? format : 'detailed',
    ...(readOnly ? {
      pagination: {
        limit,
        offset,
        has_more: hasMore,
        ...(hasMore && returnedRows > 0 ? { next_offset: offset + returnedRows } : {}),
        ...(truncated || original?.truncated === true ? { truncated: true } : {}),
        ...(typeof nextCursor === 'string' ? { next_cursor: nextCursor } : {}),
        ...(hasMore || truncated || original?.truncated === true ? { guidance: capReached
          ? `The endpoint row cap is ${endpointCap}; narrow the query or filters to retrieve results beyond that cap. Continue with next_offset only within the available window.`
          : 'Prefer many small, targeted searches using project, section, date or assignee filters. Continue with next_cursor or next_offset when supported; narrow filters for truncated nested collections.' } : {}),
      },
    } : {}),
  })
}
