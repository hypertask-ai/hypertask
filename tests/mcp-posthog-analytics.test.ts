import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import {
  recordMcpAnalytics,
  type McpAnalyticsInput,
} from '../src/lib/telemetry/mcpAnalytics'
import type { PostHogCapture } from '../src/lib/telemetry/signupAnalytics'
import {
  handleStatelessMcpRequest,
  type PortableTool,
  type StatelessMcpOptions,
} from '../src/lib/mcp-server/stateless-http'

const AUTH_FIXTURE = 'htmk_secret_bearer_token_987654321'
const RAW_SESSION_ID = 'raw-session-id-secret-424242'
const SENSITIVE_TITLE = 'SENSITIVE_TITLE_VALUE_9f31'
const SENSITIVE_DESCRIPTION = 'SENSITIVE_DESCRIPTION_VALUE_7a12'
const SENSITIVE_COMMENT = 'SENSITIVE_COMMENT_BODY_VALUE_5c88'
const SENSITIVE_UNDECLARED = 'SENSITIVE_UNDECLARED_VALUE_1e44'
const SENSITIVE_QUERY = 'SENSITIVE_QUERY_VALUE_3b07'
const SENSITIVE_DECOY = 'SENSITIVE_DECOY_VALUE_8d20'
const SENSITIVE_ERROR = 'SENSITIVE_ERROR_TEXT_VALUE_6f55'
const UNDECLARED_KEY = 'undeclaredSecretField'
const DECOY_KEY = 'hiddenDecoy'

type CapturedPayload = Parameters<PostHogCapture['captureImmediate']>[0]

const auth = { token: AUTH_FIXTURE, clientId: '985' }

const ticketTool: PortableTool = {
  name: 'create_ticket',
  description: `Create a ticket with ${SENSITIVE_DESCRIPTION}`,
  parameters: z.object({
    title: z.string(),
    description: z.string(),
    comment: z.string(),
  }),
  execute: async () => JSON.stringify({ ok: true }),
}

const outputTool: PortableTool = {
  name: 'output_tool',
  description: 'Return structured output',
  parameters: z.object({ hiddenDecoy: z.string(), query: z.string() }),
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  outputSchema: { type: 'object' },
  execute: async () => JSON.stringify({ ok: true }),
}

const outputFailureTool: PortableTool = {
  name: 'output_failure',
  description: 'Return structured output failure',
  parameters: z.object({ query: z.string() }),
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  outputSchema: { type: 'object' },
  execute: async () => `Error: ${SENSITIVE_ERROR}`,
}

const failingTool: PortableTool = {
  name: 'failing_tool',
  description: 'Throw an error',
  parameters: z.object({ ticketId: z.string() }),
  execute: async () => {
    throw new Error(SENSITIVE_ERROR)
  },
}

const echoTool: PortableTool = {
  name: 'echo',
  description: 'Repeat input',
  parameters: z.object({ text: z.string() }),
  execute: async (args) => {
    const text = typeof args === 'object' && args && 'text' in args ? String(args.text) : ''
    return JSON.stringify({ text })
  },
}

function rpc(method: string, params: Record<string, unknown> = {}): Request {
  return new Request('https://mcp.hypertask.ai/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${AUTH_FIXTURE}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
}

type CollectorOptions = {
  env?: NodeJS.ProcessEnv
  capture?: PostHogCapture['captureImmediate']
}

function createCollector(options: CollectorOptions = {}) {
  const payloads: CapturedPayload[] = []
  const errors: unknown[] = []
  const pending: Promise<unknown>[] = []
  const client: PostHogCapture = {
    captureImmediate: async (payload) => {
      if (options.capture) {
        await options.capture(payload)
        return
      }
      payloads.push(payload)
    },
  }
  const recordAnalytics = (input: McpAnalyticsInput): void => {
    recordMcpAnalytics(input, {
      client,
      env: options.env ?? { HYPERTASK_MCP_POSTHOG_ANALYTICS: 'true' },
      schedule: (promise) => {
        pending.push(promise)
      },
      onError: (error) => {
        errors.push(error)
      },
    })
  }
  const settle = async (): Promise<void> => {
    while (pending.length > 0) {
      const batch = pending.splice(0, pending.length)
      await Promise.all(batch)
    }
  }
  return { payloads, errors, recordAnalytics, settle }
}

function assertForbiddenPropertiesAbsent(payloads: readonly CapturedPayload[]): void {
  const serialized = JSON.stringify(payloads)
  for (const forbidden of ['$mcp_parameters', '$mcp_response', '$mcp_error_message']) {
    assert.equal(serialized.includes(forbidden), false)
  }
  for (const payload of payloads) {
    assert.equal('$mcp_parameters' in payload.properties, false)
    assert.equal('$mcp_response' in payload.properties, false)
    assert.equal('$mcp_error_message' in payload.properties, false)
  }
}

function assertNoSensitiveValues(payloads: readonly CapturedPayload[], values: readonly string[]): void {
  const serialized = JSON.stringify(payloads)
  for (const value of values) {
    assert.equal(serialized.includes(value), false, `payload leaked ${value}`)
  }
}

test('records all four MCP analytics events with expected properties', async () => {
  const collector = createCollector()
  const tools = [ticketTool, outputTool, outputFailureTool, failingTool, echoTool]
  const options: StatelessMcpOptions = {
    sessionId: RAW_SESSION_ID,
    recordAnalytics: collector.recordAnalytics,
  }

  const initialize = await handleStatelessMcpRequest(
    rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '1.2.3' },
    }),
    auth,
    tools,
    options,
  )
  assert.equal(initialize.status, 200)

  const listed = await handleStatelessMcpRequest(rpc('tools/list'), auth, tools, options)
  assert.equal(listed.status, 200)

  const called = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'create_ticket',
      arguments: {
        title: SENSITIVE_TITLE,
        description: SENSITIVE_DESCRIPTION,
        comment: SENSITIVE_COMMENT,
        [UNDECLARED_KEY]: SENSITIVE_UNDECLARED,
      },
    }),
    auth,
    tools,
    options,
  )
  assert.equal(called.status, 200)

  const unknown = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'missing_tool',
      arguments: { [UNDECLARED_KEY]: SENSITIVE_UNDECLARED },
    }),
    auth,
    tools,
    options,
  )
  assert.equal(unknown.status, 200)

  await collector.settle()
  assert.equal(collector.payloads.length, 4)
  const [initializePayload, listPayload, callPayload, unknownPayload] = collector.payloads
  assert.ok(initializePayload && listPayload && callPayload && unknownPayload)

  for (const payload of collector.payloads) {
    assert.equal(payload.properties.$mcp_interface, 'mcp')
    assert.equal(payload.properties.$mcp_source, 'posthog_mcp_analytics')
    assert.equal(typeof payload.properties.$mcp_duration_ms, 'number')
    const duration = payload.properties.$mcp_duration_ms
    assert.ok(typeof duration === 'number' && duration >= 0)
    assert.equal(payload.properties.$process_person_profile, false)
    assert.equal(payload.properties.$mcp_server_name, 'hyperTask')
    assert.equal(payload.properties.$mcp_server_version, '1.0.0')
    const sessionId = payload.properties.$session_id
    assert.ok(typeof sessionId === 'string' && sessionId.startsWith('ses_'))
    assert.notEqual(sessionId, RAW_SESSION_ID)
  }

  assert.equal(initializePayload.event, '$mcp_initialize')
  assert.equal(initializePayload.properties.$mcp_client_name, 'claude-code')
  assert.equal(initializePayload.properties.$mcp_client_version, '1.2.3')
  assert.equal(initializePayload.properties.$mcp_protocol_version, '2025-03-26')

  assert.equal(listPayload.event, '$mcp_tools_list')
  assert.deepEqual(listPayload.properties.$mcp_listed_tool_names, [
    'create_ticket',
    'output_tool',
    'output_failure',
    'failing_tool',
    'echo',
  ])

  assert.equal(callPayload.event, '$mcp_tool_call')
  assert.equal(callPayload.properties.$mcp_tool_name, 'create_ticket')
  assert.equal(callPayload.properties.$mcp_resource_name, 'create_ticket')
  assert.deepEqual(callPayload.properties.$mcp_input_keys, [
    'title',
    'description',
    'comment',
    '[redacted]',
  ])
  assert.equal(callPayload.properties.$mcp_is_error, false)
  assert.equal('$mcp_error_type' in callPayload.properties, false)

  assert.equal(unknownPayload.event, '$mcp_unknown_tool')
  assert.equal(unknownPayload.properties.$mcp_tool_name, 'missing_tool')
  assert.equal(unknownPayload.properties.$mcp_is_error, true)
  assert.equal(unknownPayload.properties.$mcp_error_type, 'unknown_tool')

  assertNoSensitiveValues(collector.payloads, [
    SENSITIVE_TITLE,
    SENSITIVE_DESCRIPTION,
    SENSITIVE_COMMENT,
    SENSITIVE_UNDECLARED,
    AUTH_FIXTURE,
    RAW_SESSION_ID,
    UNDECLARED_KEY,
  ])
  assertForbiddenPropertiesAbsent(collector.payloads)
})

test('records tool error variants and never leaks inputs or error text', async () => {
  const collector = createCollector()
  const options: StatelessMcpOptions = {
    sessionId: RAW_SESSION_ID,
    clientName: 'test-client',
    recordAnalytics: collector.recordAnalytics,
  }

  const outputSuccess = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'output_tool',
      arguments: { query: SENSITIVE_QUERY, [DECOY_KEY]: SENSITIVE_DECOY },
    }),
    auth,
    [outputTool, outputFailureTool, failingTool, ticketTool],
    options,
  )
  assert.equal(outputSuccess.status, 200)

  const outputError = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'output_failure',
      arguments: { query: SENSITIVE_QUERY },
    }),
    auth,
    [outputTool, outputFailureTool, failingTool, ticketTool],
    options,
  )
  assert.equal(outputError.status, 200)

  const exception = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'failing_tool',
      arguments: { ticketId: SENSITIVE_COMMENT },
    }),
    auth,
    [outputTool, outputFailureTool, failingTool, ticketTool],
    options,
  )
  assert.equal(exception.status, 200)

  const invalid = await handleStatelessMcpRequest(
    rpc('tools/call', {
      name: 'create_ticket',
      arguments: { title: SENSITIVE_TITLE, [UNDECLARED_KEY]: SENSITIVE_UNDECLARED },
    }),
    auth,
    [outputTool, outputFailureTool, failingTool, ticketTool],
    options,
  )
  assert.equal(invalid.status, 200)

  await collector.settle()
  assert.equal(collector.payloads.length, 4)
  const everyPayload = collector.payloads
  for (const payload of everyPayload) {
    assert.equal(payload.event, '$mcp_tool_call')
    assert.equal(payload.properties.$mcp_interface, 'mcp')
    assert.equal(payload.properties.$mcp_source, 'posthog_mcp_analytics')
    assert.equal(typeof payload.properties.$mcp_duration_ms, 'number')
    assert.equal(payload.properties.$process_person_profile, false)
    const sessionId = payload.properties.$session_id
    assert.ok(typeof sessionId === 'string' && sessionId.startsWith('ses_'))
    assert.notEqual(sessionId, RAW_SESSION_ID)
  }

  const [successPayload, outputErrorPayload, exceptionPayload, invalidPayload] = everyPayload
  assert.ok(successPayload && outputErrorPayload && exceptionPayload && invalidPayload)

  assert.deepEqual(successPayload.properties.$mcp_input_keys, ['query', '[redacted]'])
  assert.equal(successPayload.properties.$mcp_is_error, false)
  assert.equal('$mcp_error_type' in successPayload.properties, false)

  assert.deepEqual(outputErrorPayload.properties.$mcp_input_keys, ['query'])
  assert.equal(outputErrorPayload.properties.$mcp_is_error, true)
  assert.equal(outputErrorPayload.properties.$mcp_error_type, 'tool_error')

  assert.deepEqual(exceptionPayload.properties.$mcp_input_keys, ['ticketId'])
  assert.equal(exceptionPayload.properties.$mcp_is_error, true)
  assert.equal(exceptionPayload.properties.$mcp_error_type, 'exception')

  assert.deepEqual(invalidPayload.properties.$mcp_input_keys, ['title', '[redacted]'])
  assert.equal(invalidPayload.properties.$mcp_is_error, true)
  assert.equal(invalidPayload.properties.$mcp_error_type, 'invalid_arguments')

  assertNoSensitiveValues(everyPayload, [
    SENSITIVE_TITLE,
    SENSITIVE_DESCRIPTION,
    SENSITIVE_COMMENT,
    SENSITIVE_UNDECLARED,
    SENSITIVE_QUERY,
    SENSITIVE_DECOY,
    SENSITIVE_ERROR,
    AUTH_FIXTURE,
    RAW_SESSION_ID,
    UNDECLARED_KEY,
    DECOY_KEY,
  ])
  assertForbiddenPropertiesAbsent(everyPayload)
})

test('passes async resolveClientName only when options.clientName is unset', async () => {
  const captured: McpAnalyticsInput[] = []
  const recordAnalytics = (input: McpAnalyticsInput): void => {
    captured.push(input)
  }

  const withoutClient = await handleStatelessMcpRequest(
    rpc('tools/list'),
    auth,
    [echoTool],
    { recordAnalytics },
  )
  assert.equal(withoutClient.status, 200)
  assert.equal(captured.length, 1)
  const first = captured[0]
  assert.ok(first)
  assert.equal(first.clientName, undefined)
  assert.equal(typeof first.resolveClientName, 'function')
  assert.equal(first.surface, 'streamable_http')

  captured.length = 0
  const withClient = await handleStatelessMcpRequest(
    rpc('tools/list'),
    auth,
    [echoTool],
    { recordAnalytics, clientName: 'known-client' },
  )
  assert.equal(withClient.status, 200)
  const second = captured[0]
  assert.ok(second)
  assert.equal(second.clientName, 'known-client')
  assert.equal(second.resolveClientName, undefined)
})

test('kill switch skips PostHog capture for false and 0', async () => {
  const input: McpAnalyticsInput = {
    event: '$mcp_tool_call',
    distinctId: 'test-user',
    durationMs: 1,
    protocolVersion: '2025-03-26',
    serverName: 'hyperTask',
    serverVersion: '1.0.0',
    surface: 'streamable_http',
    toolName: 'echo',
    inputKeys: ['text'],
    isError: false,
  }

  for (const value of ['false', '0']) {
    let captures = 0
    let scheduled = 0
    recordMcpAnalytics(input, {
      client: {
        captureImmediate: async () => {
          captures += 1
        },
      },
      env: { HYPERTASK_MCP_POSTHOG_ANALYTICS: value },
      schedule: () => {
        scheduled += 1
      },
      onError: () => {},
    })
    assert.equal(captures, 0)
    assert.equal(scheduled, 0)
  }

  let enabledCaptures = 0
  const scheduledPromises: Promise<unknown>[] = []
  recordMcpAnalytics(input, {
    client: {
      captureImmediate: async () => {
        enabledCaptures += 1
      },
    },
    env: {},
    schedule: (promise) => {
      scheduledPromises.push(promise)
    },
    onError: () => {},
  })
  assert.equal(scheduledPromises.length, 1)
  await Promise.all(scheduledPromises)
  assert.equal(enabledCaptures, 1)
})

test('throwing PostHog capture never breaks MCP tool execution', async () => {
  const collector = createCollector({
    capture: async () => {
      throw new Error('capture down')
    },
  })

  const response = await handleStatelessMcpRequest(
    rpc('tools/call', { name: 'echo', arguments: { text: 'still works' } }),
    auth,
    [echoTool],
    {
      clientName: 'test-client',
      recordAnalytics: collector.recordAnalytics,
    },
  )
  assert.equal(response.status, 200)
  assert.match(await response.text(), /still works/)
  await collector.settle()
  assert.equal(collector.payloads.length, 0)
  assert.ok(collector.errors.length > 0)
})

test('throwing recordAnalytics never breaks MCP requests', async () => {
  const options: StatelessMcpOptions = {
    clientName: 'test-client',
    recordAnalytics: () => {
      throw new Error('recorder down')
    },
  }

  const initialize = await handleStatelessMcpRequest(
    rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '1.2.3' },
    }),
    auth,
    [echoTool],
    options,
  )
  assert.equal(initialize.status, 200)

  const list = await handleStatelessMcpRequest(rpc('tools/list'), auth, [echoTool], options)
  assert.equal(list.status, 200)

  const call = await handleStatelessMcpRequest(
    rpc('tools/call', { name: 'echo', arguments: { text: 'still works' } }),
    auth,
    [echoTool],
    options,
  )
  assert.equal(call.status, 200)
  assert.match(await call.text(), /still works/)

  const unknown = await handleStatelessMcpRequest(
    rpc('tools/call', { name: 'missing_tool', arguments: {} }),
    auth,
    [echoTool],
    options,
  )
  assert.equal(unknown.status, 200)
})
