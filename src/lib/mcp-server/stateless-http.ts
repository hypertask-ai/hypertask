import { getFeedbackClient, rememberFeedbackClient } from '@/lib/aiFeedback/clientInfo'
import { feedbackClient } from '@/lib/aiFeedback/input'
import { queueAiFeedback } from '@/lib/aiFeedback/automatic'
import type { UserId } from '@/lib/ids'
import { recordMcpAnalytics, safeMcpInputKeys } from '@/lib/telemetry/mcpAnalytics'
import type {
  McpAnalyticsErrorType,
  McpAnalyticsEventName,
  McpAnalyticsInput,
  McpAnalyticsSurface,
} from '@/lib/telemetry/mcpAnalytics'
import crypto from 'node:crypto'
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import { jsonSchemaFor, listToolsDeferred, parseStructuredContent, toolsForConnect, listMetaTools } from './deferred-tools'
import { compactListedSchema, LISTED_OUTPUT_SCHEMA } from './schema-defs'
import { CONSOLIDATED_OUTPUT_SCHEMA, executeToolResult, toolErrorResult } from './tool-response'
import { unknownToolMessage } from './nearest-tool'
import { SEARCH_TOOLS_NAME, DESCRIBE_TOOL_NAME } from './config/tool-summaries'
import { getMcpRequestOrigin } from './resource-url'
import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails'
import { attachRequestId } from '@/lib/api/requestId'

export function agentChatInstructions(tools: readonly PortableTool[]): string | undefined {
  if (!tools.some((tool) => tool.name === 'hypertask_chat_inbox')) return undefined
  return 'Agent Chat: use your own agent token. Call hypertask_chat_inbox at startup and on your next run to read unanswered sidebar chats. Reply with hypertask_chat_reply using sessionId as session_id and the message id as reply_to_message_id. No separate chat registration is needed. POST /api/mcp/chat/heartbeat with {} while you are listening so the sidebar says Online. The same listen and reply commands are hypertask chat listen and hypertask chat reply.'
}

const SERVER_INSTRUCTIONS = 'Hypertask is a project board. Boards are projects: hypertask_projects lists them and gives project_id and section_id. Tasks are tickets such as HTPR-123: read or change them with hypertask_tasks, find them by words with hypertask_search. Use hypertask_comments for ticket discussion and hypertask_drafts for text a person should review before it is visible. These tools take { action, input }. Reads return 20 short rows; limit goes up to 50 and response_format "detailed" adds every field. Delete or archive only when the user asks for it.'

const CODE_MODE_INSTRUCTIONS = 'Code Mode: call hypertask_code_search with plain words such as "create a task" to get the tool, action and input fields. Then call hypertask_code_execute once with a script that awaits hypertask.call(name, { action, input }) and returns only what you need. Reach every other hypertask_ tool the same way. Finished writes are not undone when a script fails, so check before retrying.'

const META_MODE_INSTRUCTIONS = `Only two tools are listed on this connection. Call ${SEARCH_TOOLS_NAME} with plain words such as "create a task" to find the right tool, then call ${DESCRIBE_TOOL_NAME} with its exact name to get the input fields. Then call that tool by name.`

function metaToolsFor(request: Request, tools: readonly PortableTool[]) {
  return new URL(request.url).searchParams.get('tools') === 'meta' ? listMetaTools(tools) : []
}

function discoveryInstructions(tools: readonly PortableTool[], metaOnly: boolean): string | undefined {
  if (metaOnly) return META_MODE_INSTRUCTIONS
  return tools.some((tool) => tool.name === 'hypertask_code_search') ? CODE_MODE_INSTRUCTIONS : undefined
}

export function serverInstructions(tools: readonly PortableTool[], metaOnly = false): string {
  return [
    SERVER_INSTRUCTIONS,
    discoveryInstructions(tools, metaOnly),
    agentChatInstructions(tools),
  ].filter((part) => part !== undefined).join('\n\n')
}

export function mcpServerVersion(env: Record<string, string | undefined> = process.env): string {
  const build = env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7)
  return build ? `1.0.0+${build}` : '1.0.0'
}

export const MCP_SERVER_INFO = {
  name: 'hyperTask',
  version: mcpServerVersion(),
}

const STATELESS_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
] as const

const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

const ACCEPTED_PROTOCOL_HEADERS: ReadonlySet<string> = new Set([
  '2026-07-28',
  ...STATELESS_PROTOCOL_VERSIONS,
  '2024-11-05',
])

export function negotiateProtocolVersion(requested: string | null | undefined): string {
  if (!requested) return DEFAULT_PROTOCOL_VERSION
  return STATELESS_PROTOCOL_VERSIONS.find((version) => version <= requested) ?? DEFAULT_PROTOCOL_VERSION
}

const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource'

export type PortableTool = {
  name: string
  description: string
  parameters: z.ZodObject<z.ZodRawShape>
  actionParameters?: Readonly<Record<string, z.ZodObject<z.ZodRawShape>>>
  checkedActionParameters?: Readonly<Record<string, z.ZodObject<z.ZodRawShape>>>
  annotations?: ToolAnnotations
  inputSchema?: Record<string, unknown>
  normalizeArguments?: (args: unknown) => unknown
  errorHints?: { ticketNumberShape?: boolean; renamedField?: boolean; nearestField?: boolean }
  documentedFields?: readonly string[]
  outputSchema?: Record<string, unknown>
  input_examples?: unknown[]
  hidden?: boolean
  execute: (
    args: unknown,
    token: string,
    invocation?: { requestId: string; clientFingerprint: string; sessionId?: string; clientName?: string }
  ) => Promise<string>
}

export type StatelessMcpAuth = {
  token: string
  clientId: string
}

type JsonRpcId = string | number | null

type JsonRpcMessage = {
  jsonrpc?: unknown
  id?: JsonRpcId
  method?: unknown
  params?: unknown
  result?: unknown
  error?: unknown
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Session-Id, X-Request-Id',
  'Access-Control-Expose-Headers': 'MCP-Protocol-Version, WWW-Authenticate, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Request-Id',
}

export async function mcpUnauthorizedResponse(request: Request): Promise<Response> {
  const origin = await getMcpRequestOrigin(request)
  const resourceUrl = new URL(RESOURCE_METADATA_PATH, origin ?? request.url).href
  const refusedToken = /^Bearer\s+\S/i.test(request.headers.get('Authorization') ?? '')
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'Authentication required. Send a bearer token on every request.',
      },
      id: null,
    }),
    {
      status: 401,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer realm="hypertask-mcp", ${refusedToken ? 'error="invalid_token", ' : ''}resource_metadata="${resourceUrl}"`,
      },
    }
  )
}

export function mcpRateLimitedResponse(retryAfter: string): Response {
  const body = jsonRpcError(null, -32029, `Rate limit exceeded. Retry in ${retryAfter} seconds.`)
  return Response.json(body, { status: 429, headers: { ...CORS_HEADERS, 'Retry-After': retryAfter } })
}

export function mcpInternalErrorResponse(): Response {
  return Response.json(jsonRpcError(null, -32603, 'Internal error'), { status: 500, headers: CORS_HEADERS })
}

function protocolVersionFrom(request: Request, requested?: unknown): string {
  return negotiateProtocolVersion(
    typeof requested === 'string' ? requested : request.headers.get('mcp-protocol-version')
  )
}

export type StatelessMcpOptions = {
  deferred?: boolean
  sessionId?: string
  clientName?: string
  unknownToolHint?: boolean
  surface?: McpAnalyticsSurface
  recordAnalytics?: (input: McpAnalyticsInput) => void
}

const deferredByRequest = new WeakMap<Request, true>()

function declaredInputKeys(tool: PortableTool): ReadonlySet<string> | undefined {
  const properties = tool.inputSchema?.properties
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    return new Set(Object.keys(properties))
  }
  const shape = tool.parameters?.shape
  return shape && typeof shape === 'object' ? new Set(Object.keys(shape)) : undefined
}

function emitMcpAnalytics(
  options: StatelessMcpOptions,
  auth: StatelessMcpAuth,
  input: {
    event: McpAnalyticsEventName
    durationMs: number
    protocolVersion: string
    clientName?: string
    clientVersion?: string
    toolName?: string
    listedToolNames?: readonly string[]
    inputKeys?: readonly string[]
    isError?: boolean
    errorType?: McpAnalyticsErrorType
  },
): void {
  const clientName = input.clientName ?? options.clientName
  try {
    const recorder = options.recordAnalytics ?? recordMcpAnalytics
    recorder({
      event: input.event,
      distinctId: crypto.createHash('sha256').update(auth.token).digest('hex'),
      durationMs: input.durationMs,
      protocolVersion: input.protocolVersion,
      serverName: MCP_SERVER_INFO.name,
      serverVersion: MCP_SERVER_INFO.version,
      surface: options.surface ?? 'streamable_http',
      ...(clientName ? { clientName } : {}),
      ...(input.clientVersion ? { clientVersion: input.clientVersion } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.listedToolNames ? { listedToolNames: input.listedToolNames } : {}),
      ...(input.inputKeys !== undefined ? { inputKeys: input.inputKeys } : {}),
      ...(input.isError !== undefined ? { isError: input.isError } : {}),
      ...(input.errorType ? { errorType: input.errorType } : {}),
      ...(!clientName ? { resolveClientName: () => getFeedbackClient(auth.token) } : {}),
    })
  } catch (error) {
    console.warn('[mcp-stateless-http] analytics failed', error instanceof Error ? error.message : 'unknown')
  }
}

function jsonRpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: '2.0' as const,
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  }
}

function jsonRpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: '2.0' as const, id, result }
}

function isJsonRpcMessage(value: unknown): value is JsonRpcMessage {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNotification(message: JsonRpcMessage): boolean {
  return message.id === undefined && typeof message.method === 'string'
}

function objectParams(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function methodNotAllowed(request: Request): Response {
  const allow = 'POST, OPTIONS'
  const detail = `Method ${request.method} not allowed. Allowed: ${allow}`
  return attachRequestId(request, Response.json(
    { success: false, code: 'method_not_allowed', ...problemFields(405, detail, request), error: detail },
    { status: 405, headers: { ...CORS_HEADERS, Allow: allow, 'Content-Type': PROBLEM_CONTENT_TYPE } },
  ))
}

function acceptsSseOnly(accept: string | null): boolean {
  if (!accept) return false
  const wantsSse = accept.includes('text/event-stream')
  const wantsJson = accept.includes('application/json')
  return wantsSse && !wantsJson
}

function respond(
  request: Request,
  body: unknown,
  status: number,
  protocolVersion: string
): Response {
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    'MCP-Protocol-Version': protocolVersion,
    'Cache-Control': 'private, no-store',
  }
  if (status === 202) {
    return new Response(null, { status, headers })
  }
  const payload = JSON.stringify(body)
  if (acceptsSseOnly(request.headers.get('accept'))) {
    return new Response(`event: message\ndata: ${payload}\n\n`, {
      status,
      headers: {
        ...headers,
        'Content-Type': 'text/event-stream',
      },
    })
  }
  return new Response(payload, {
    status,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
  })
}

function refuseUnsupportedProtocol(request: Request): Response | undefined {
  const requested = request.headers.get('mcp-protocol-version')
  if (!requested || ACCEPTED_PROTOCOL_HEADERS.has(requested)) return undefined
  const supported = [...STATELESS_PROTOCOL_VERSIONS]
  const message = `Unsupported MCP-Protocol-Version. Supported versions: ${supported.join(', ')}`
  return respond(
    request,
    jsonRpcError(null, -32000, message, { supported, requested: requested.slice(0, 80) }),
    400,
    DEFAULT_PROTOCOL_VERSION
  )
}

async function dispatchMethod(
  message: JsonRpcMessage,
  request: Request,
  auth: StatelessMcpAuth,
  tools: readonly PortableTool[],
  options: StatelessMcpOptions,
): Promise<unknown> {
  const id = (message.id ?? null) as JsonRpcId
  const startedAt = Date.now()
  const method = typeof message.method === 'string' ? message.method : ''
  const params = objectParams(message.params)
  const protocolVersion = protocolVersionFrom(request, params.protocolVersion)
  const deferred = deferredByRequest.has(request)

  switch (method) {
    case 'initialize': {
      const clientInfo = objectParams(params.clientInfo)
      const clientName = feedbackClient(clientInfo.name)
      if (clientName) {
        options.clientName = clientName
        rememberFeedbackClient(auth.token, clientName, Number(auth.clientId))
      }
      const clientVersion = typeof clientInfo.version === 'string' ? clientInfo.version : undefined
      emitMcpAnalytics(options, auth, {
        event: '$mcp_initialize',
        durationMs: Date.now() - startedAt,
        protocolVersion,
        ...(clientName ? { clientName } : {}),
        ...(clientVersion ? { clientVersion } : {}),
      })
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: MCP_SERVER_INFO,
        instructions: serverInstructions(tools, metaToolsFor(request, tools).length > 0),
      })
    }
    case 'ping':
      return jsonRpcResult(id, {})
    case 'tools/list': {
      if (!tools.some((tool) => !tool.hidden && tool.name !== SEARCH_TOOLS_NAME && tool.name !== DESCRIBE_TOOL_NAME)) queueAiFeedback({ surface: 'mcp', tool: 'tools/list', errorCode: 'empty-tools-list' }, Number(auth.clientId) as UserId)
      const metaTools = metaToolsFor(request, tools)
      const listedTools = metaTools.length ? metaTools : deferred
        ? listToolsDeferred(tools)
        : tools.filter((tool) => !tool.hidden).map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: compactListedSchema(tool.inputSchema ?? jsonSchemaFor(tool.parameters), tool.name),
            ...(tool.annotations ? { annotations: tool.annotations } : {}),
            ...(tool.outputSchema ? { outputSchema: tool.outputSchema === CONSOLIDATED_OUTPUT_SCHEMA ? LISTED_OUTPUT_SCHEMA : tool.outputSchema } : {}),
            ...(tool.input_examples?.length ? { input_examples: tool.input_examples } : {}),
          }))
      emitMcpAnalytics(options, auth, {
        event: '$mcp_tools_list',
        durationMs: Date.now() - startedAt,
        protocolVersion,
        listedToolNames: listedTools.map((tool) => tool.name),
      })
      return jsonRpcResult(id, { tools: listedTools })
    }
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : ''
      const tool = tools.find((candidate) => candidate.name === name)
      if (!tool) {
        emitMcpAnalytics(options, auth, {
          event: '$mcp_unknown_tool',
          durationMs: Date.now() - startedAt,
          protocolVersion,
          ...(name ? { toolName: name } : {}),
          isError: true,
          errorType: 'unknown_tool',
        })
        const names = tools.filter((candidate) => !candidate.hidden).map((candidate) => candidate.name)
        const advertisesSchemas = tools.some((candidate) => candidate.inputSchema)
        if (options.unknownToolHint) {
          const message = unknownToolMessage(name, names, true)
          return advertisesSchemas
            ? jsonRpcResult(id, toolErrorResult(new Error(message)))
            : jsonRpcError(id, -32602, message)
        }
        if (advertisesSchemas) {
          return jsonRpcResult(id, toolErrorResult(new Error(unknownToolMessage(name, names, false))))
        }
        return jsonRpcError(id, -32602, `Unknown tool: ${name || '(missing)'}`)
      }
      const rawArgs = params.arguments === undefined ? {} : params.arguments
      const inputKeys = safeMcpInputKeys(rawArgs, declaredInputKeys(tool))
      if (tool.outputSchema) {
        const result = await executeToolResult(tool, rawArgs, auth.token, {
          requestId: id === null ? crypto.randomUUID() : String(id),
          clientFingerprint: crypto.createHash('sha256').update(auth.token).digest('hex'),
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
          ...(options.clientName ? { clientName: options.clientName } : {}),
        })
        const errorType: McpAnalyticsErrorType | undefined = result.isError ? 'tool_error' : undefined
        emitMcpAnalytics(options, auth, {
          event: '$mcp_tool_call',
          durationMs: Date.now() - startedAt,
          protocolVersion,
          toolName: tool.name,
          ...(inputKeys !== undefined ? { inputKeys } : {}),
          isError: result.isError === true,
          ...(errorType ? { errorType } : {}),
        })
        return jsonRpcResult(id, result)
      }
      const parsed = tool.parameters.safeParse(tool.normalizeArguments ? tool.normalizeArguments(rawArgs) : rawArgs)
      if (!parsed.success) {
        emitMcpAnalytics(options, auth, {
          event: '$mcp_tool_call',
          durationMs: Date.now() - startedAt,
          protocolVersion,
          toolName: tool.name,
          ...(inputKeys !== undefined ? { inputKeys } : {}),
          isError: true,
          errorType: 'invalid_arguments',
        })
        return jsonRpcError(id, -32602, 'Invalid tool arguments', parsed.error.flatten())
      }
      const requestId = id === null ? crypto.randomUUID() : String(id)
      try {
        const text = await tool.execute(parsed.data, auth.token, {
          requestId,
          clientFingerprint: crypto.createHash('sha256').update(auth.token).digest('hex'),
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
          ...(options.clientName ? { clientName: options.clientName } : {}),
        })
        emitMcpAnalytics(options, auth, {
          event: '$mcp_tool_call',
          durationMs: Date.now() - startedAt,
          protocolVersion,
          toolName: tool.name,
          ...(inputKeys !== undefined ? { inputKeys } : {}),
          isError: false,
        })
        if (deferred) {
          const structured = parseStructuredContent(text)
          if (structured) {
            return jsonRpcResult(id, {
              content: [{ type: 'text', text }],
              structuredContent: structured,
            })
          }
        }
        return jsonRpcResult(id, {
          content: [{ type: 'text', text }],
        })
      } catch (error) {
        emitMcpAnalytics(options, auth, {
          event: '$mcp_tool_call',
          durationMs: Date.now() - startedAt,
          protocolVersion,
          toolName: tool.name,
          ...(inputKeys !== undefined ? { inputKeys } : {}),
          isError: true,
          errorType: 'exception',
        })
        const messageText = error instanceof Error ? error.message : 'Tool failed'
        return jsonRpcResult(id, {
          content: [{ type: 'text', text: messageText }],
          isError: true,
        })
      }
    }
    case 'resources/list':
      return jsonRpcResult(id, { resources: [] })
    case 'resources/templates/list':
      return jsonRpcResult(id, { resourceTemplates: [] })
    case 'prompts/list':
      return jsonRpcResult(id, { prompts: [] })
    case 'logging/setLevel':
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null
    default:
      return jsonRpcError(id, -32601, `Method not found: ${method || '(missing)'}`)
  }
}

export async function handleStatelessMcpRequest(
  request: Request,
  auth: StatelessMcpAuth | AuthInfo | null,
  tools: readonly PortableTool[],
  options: StatelessMcpOptions = {}
): Promise<Response> {
  if (options.deferred) {
    deferredByRequest.set(request, true)
    tools = toolsForConnect(tools, true)
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }

  if (request.method !== 'POST') {
    if ((request.method === 'GET' || request.method === 'DELETE') && !auth?.token) {
      return mcpUnauthorizedResponse(request)
    }
    return methodNotAllowed(request)
  }

  if (!auth?.token) return mcpUnauthorizedResponse(request)
  const caller: StatelessMcpAuth = {
    token: auth.token,
    clientId: String(auth.clientId ?? ''),
  }

  const refusal = refuseUnsupportedProtocol(request)
  if (refusal) return refusal

  const protocolVersion = protocolVersionFrom(request)
  let parsed: unknown
  try {
    parsed = await request.json()
  } catch {
    return respond(
      request,
      jsonRpcError(null, -32700, 'Parse error'),
      400,
      protocolVersion
    )
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return respond(
        request,
        jsonRpcError(null, -32600, 'Invalid Request'),
        400,
        protocolVersion
      )
    }
  } else if (!isJsonRpcMessage(parsed)) {
    return respond(
      request,
      jsonRpcError(null, -32600, 'Invalid Request'),
      400,
      protocolVersion
    )
  }

  const messages = Array.isArray(parsed) ? parsed : [parsed]
  const responses: unknown[] = []
  for (const candidate of messages) {
    if (!isJsonRpcMessage(candidate)) {
      responses.push(jsonRpcError(null, -32600, 'Invalid Request'))
      continue
    }
    if (candidate.jsonrpc !== '2.0' || typeof candidate.method !== 'string') {
      if (!isNotification(candidate)) {
        responses.push(jsonRpcError((candidate.id ?? null) as JsonRpcId, -32600, 'Invalid Request'))
      }
      continue
    }
    if (isNotification(candidate)) {
      await dispatchMethod(candidate, request, caller, tools, options)
      continue
    }
    const result = await dispatchMethod(candidate, request, caller, tools, options)
    if (result !== null) responses.push(result)
  }

  if (responses.length === 0) {
    return respond(request, null, 202, protocolVersion)
  }

  const firstMessage = messages.find(isJsonRpcMessage)
  return respond(
    request,
    Array.isArray(parsed) ? responses : responses[0],
    200,
    protocolVersionFrom(request, objectParams(firstMessage?.params).protocolVersion)
  )
}
