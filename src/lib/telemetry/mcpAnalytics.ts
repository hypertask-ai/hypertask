import crypto from 'node:crypto'
import { waitUntil } from '@vercel/functions'
import { postHogClient, type PostHogCapture } from './signupAnalytics'

export const POSTHOG_MCP_ANALYTICS_SOURCE = 'posthog_mcp_analytics'

export type McpAnalyticsEventName =
  | '$mcp_initialize'
  | '$mcp_tools_list'
  | '$mcp_tool_call'
  | '$mcp_unknown_tool'

export type McpAnalyticsSurface = 'streamable_http' | 'legacy_sse'

export type McpAnalyticsErrorType =
  | 'invalid_arguments'
  | 'tool_error'
  | 'exception'
  | 'unknown_tool'

export type McpAnalyticsInput = {
  event: McpAnalyticsEventName
  distinctId: string
  durationMs: number
  protocolVersion: string
  serverName: string
  serverVersion: string
  surface: McpAnalyticsSurface
  clientName?: string
  clientVersion?: string
  clientUserAgent?: string
  sessionId?: string
  toolName?: string
  listedToolNames?: readonly string[]
  inputKeys?: readonly string[]
  isError?: boolean
  errorType?: McpAnalyticsErrorType
  resolveClientName?: () => Promise<string | undefined>
}

export type McpAnalyticsEnv = Readonly<Record<string, string | undefined>>

export type McpAnalyticsDependencies = {
  client?: PostHogCapture
  schedule?: (promise: Promise<unknown>) => void
  onError?: (error: unknown) => void
  env?: McpAnalyticsEnv
}

const MAX_TOOL_NAME_LENGTH = 120
const MAX_STRING_LENGTH = 200
const MAX_SERVER_BUILD_LENGTH = 256

export function isMcpPostHogAnalyticsEnabled(env: McpAnalyticsEnv = process.env): boolean {
  const flag = env.HYPERTASK_MCP_POSTHOG_ANALYTICS?.trim().toLowerCase()
  return flag !== 'false' && flag !== '0'
}

export function deriveMcpSessionId(rawSessionId?: string | null): string | undefined {
  const trimmed = rawSessionId?.trim()
  if (!trimmed) return undefined
  const digest = crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 32)
  return `ses_${digest}`
}

export function safeMcpInputKeys(
  rawArgs: unknown,
  declaredKeys?: ReadonlySet<string>,
): string[] | undefined {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return undefined
  const keys = Object.keys(rawArgs as Record<string, unknown>)
  if (keys.length === 0) return []
  const result: string[] = []
  let hasRedacted = false
  for (const key of keys) {
    if (declaredKeys && declaredKeys.has(key)) {
      result.push(key)
    } else if (!hasRedacted) {
      hasRedacted = true
      result.push('[redacted]')
    }
  }
  return result
}

function cleanText(value: string | undefined, maxLength = MAX_STRING_LENGTH): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed.slice(0, maxLength) : undefined
}

function serverBuildFrom(env: McpAnalyticsEnv): string | undefined {
  const raw = env.VERCEL_GIT_COMMIT_SHA || env.NEXT_PUBLIC_APP_VERSION
  return cleanText(raw, MAX_SERVER_BUILD_LENGTH)
}

export function buildMcpAnalyticsPayload(
  input: McpAnalyticsInput,
  env: McpAnalyticsEnv = process.env,
): {
  distinctId: string
  event: McpAnalyticsEventName
  properties: Record<string, unknown>
} {
  const properties: Record<string, unknown> = {
    $mcp_interface: 'mcp',
    $mcp_source: POSTHOG_MCP_ANALYTICS_SOURCE,
    $mcp_server_name: input.serverName,
    $mcp_server_version: input.serverVersion,
    $mcp_protocol_version: input.protocolVersion,
    $mcp_duration_ms: Math.max(0, Math.round(input.durationMs)),
    $process_person_profile: false,
    environment: env.VERCEL_ENV || env.NODE_ENV || 'unknown',
    mcp_surface: input.surface,
  }

  const serverBuild = serverBuildFrom(env)
  if (serverBuild) properties.$mcp_server_build = serverBuild

  const sessionId = deriveMcpSessionId(input.sessionId)
  if (sessionId) properties.$session_id = sessionId

  const clientName = cleanText(input.clientName)
  if (clientName) properties.$mcp_client_name = clientName

  const clientVersion = cleanText(input.clientVersion)
  if (clientVersion) properties.$mcp_client_version = clientVersion

  const clientUserAgent = cleanText(input.clientUserAgent)
  if (clientUserAgent) properties.$mcp_client_user_agent = clientUserAgent

  const toolName = cleanText(input.toolName, MAX_TOOL_NAME_LENGTH)
  if (toolName) {
    properties.$mcp_resource_name = toolName
    if (input.event === '$mcp_tool_call' || input.event === '$mcp_unknown_tool') {
      properties.$mcp_tool_name = toolName
    }
  }

  if (input.event === '$mcp_tools_list' && input.listedToolNames && input.listedToolNames.length > 0) {
    properties.$mcp_listed_tool_names = [...input.listedToolNames]
  }

  if (input.event === '$mcp_tool_call' && input.inputKeys !== undefined) {
    properties.$mcp_input_keys = [...input.inputKeys]
  }

  if (input.isError !== undefined) {
    properties.$mcp_is_error = input.isError
  }

  if (input.isError && input.errorType) {
    properties.$mcp_error_type = input.errorType
  }

  return {
    distinctId: cleanText(input.distinctId) ?? 'mcp-anonymous',
    event: input.event,
    properties,
  }
}

export function recordMcpAnalytics(
  input: McpAnalyticsInput,
  dependencies: McpAnalyticsDependencies = {},
): void {
  const env = dependencies.env ?? process.env
  if (!isMcpPostHogAnalyticsEnabled(env)) return

  const reportError =
    dependencies.onError ??
    (() => {
      console.warn('[mcp-analytics] PostHog capture failed')
    })

  let captureClient: PostHogCapture | undefined
  try {
    captureClient = dependencies.client ?? postHogClient()
  } catch (error) {
    reportError(error)
    return
  }
  if (!captureClient) return

  const work = (async () => {
    let clientName = input.clientName
    if (!clientName && input.resolveClientName) {
      try {
        clientName = await input.resolveClientName()
      } catch {
        clientName = undefined
      }
    }
    const payload = buildMcpAnalyticsPayload(
      clientName ? { ...input, clientName } : input,
      env,
    )
    await captureClient.captureImmediate(payload)
  })().catch(reportError)

  try {
    (dependencies.schedule ?? waitUntil)(work)
  } catch (error) {
    reportError(error)
    void work
  }
}
