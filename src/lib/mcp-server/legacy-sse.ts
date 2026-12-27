import { boardAccessCatalog } from "./board-access-catalog";
import { observeFeedbackTools } from '@/lib/aiFeedback/automatic'
import { rememberFeedbackClient } from '@/lib/aiFeedback/clientInfo'
import { feedbackClient } from '@/lib/aiFeedback/input'
import { recordMcpAnalytics } from '@/lib/telemetry/mcpAnalytics'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type { ServerResponse } from 'node:http'
import { PassThrough, Readable } from 'node:stream'
import crypto from 'node:crypto'
import { publishLegacySse, publishLegacySseAcrossProcesses, subscribeLegacySseAcrossProcesses } from './legacySseBus'
import {
  handleStatelessMcpRequest,
  MCP_SERVER_INFO,
  negotiateProtocolVersion,
  type PortableTool,
} from './stateless-http'
import { selectMcpTools } from './consolidated-tools'
import { appendCodeModeTools } from './code-mode'
import { appendAgentChatTools } from './tools/chat-inbox.tool'
import { getAgentPresenceTool } from './tools/agent-presence.tool'
import { getAgentRole } from '@/lib/mcp/agents/scopes'
import type { ManagementPermissions } from '@/lib/mcp/managementPermissions'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { withMcpExecutionContext } from '@/lib/mcp/operationContext'
import { actAsAgentAvailable } from './utils/actAsAgentCatalog'

export { publishLegacySse } from './legacySseBus'

export const LEGACY_SSE_LIFETIME_MS = 780 * 1000
export const LEGACY_SSE_KEEPALIVE_MS = 60 * 1000

type RelayMessage = {
  replyChannel: string
  body: unknown
  authInfo: AuthInfo
}

export function isLegacySseRequest(request: Request): boolean {
  return ['/sse', '/message'].includes(new URL(request.url).pathname)
}

export async function handleLegacySseRequest(
  request: Request,
  authInfo: AuthInfo,
  tools: readonly PortableTool[],
  initialTools: readonly PortableTool[] = tools,
): Promise<Response> {
  const url = new URL(request.url)
  const isStream = url.pathname === '/sse'
  if (request.method !== (isStream ? 'GET' : 'POST')) {
    return new Response('Method Not Allowed', { status: 405 })
  }
  if (isStream) {
    const accept = request.headers.get('accept')
    if (accept && !['text/event-stream', '*/*', 'text/*'].some((type) => accept.includes(type))) {
      return new Response('Not Acceptable', { status: 406 })
    }
  }
  const sessionId = url.searchParams.get('sessionId')
  if (!isStream && !sessionId) {
    return new Response('No sessionId provided', { status: 400 })
  }
  if (!isStream && !request.headers.get('content-type')?.split(';')[0].trim().includes('application/json')) {
    return new Response('Expected application/json', { status: 400 })
  }
  let body: unknown
  if (!isStream) {
    try {
      body = await request.json()
    } catch {
      return new Response('Invalid JSON', { status: 400 })
    }
  }
  try {
    if (!isStream) {
      const replyChannel = `mcp:legacy:reply:${crypto.randomUUID()}`
      let timer: ReturnType<typeof setTimeout> | undefined
      let aborted: (() => void) | undefined
      let unsubscribe = () => {}
      try {
        let settle!: (response: Response) => void
        const response = new Promise<Response>((resolve) => { settle = resolve })
        unsubscribe = await subscribeLegacySseAcrossProcesses(replyChannel, (message) => {
          try {
            const result = JSON.parse(message) as { status: number; body: string }
            settle(new Response(result.body, { status: result.status }))
          } catch {
            settle(new Response('Invalid relay response', { status: 502 }))
          }
        })
        timer = setTimeout(() => settle(new Response('Request timed out', { status: 408 })), 10000)
        aborted = () => settle(new Response('Request cancelled', { status: 408 }))
        request.signal.addEventListener('abort', aborted, { once: true })
        if (request.signal.aborted) aborted()
        else {
          const listeners = await publishLegacySseAcrossProcesses(`mcp:legacy:session:${sessionId}`, JSON.stringify({
            replyChannel, body, authInfo,
          } satisfies RelayMessage))
          if (!listeners) settle(new Response('SSE session not found', { status: 404 }))
        }
        return await response
      } finally {
        if (timer) clearTimeout(timer)
        if (aborted) request.signal.removeEventListener('abort', aborted)
        unsubscribe()
      }
    }

    const stream = new PassThrough()
    const response = Object.assign(stream, { writeHead: () => response })
    const transport = new SSEServerTransport('/message', response as unknown as ServerResponse)
    const server = new McpServer(MCP_SERVER_INFO)
    const register = (catalog: readonly PortableTool[]) => {
      for (const tool of catalog) {
        server.registerTool(tool.name, {
          description: tool.description,
          inputSchema: tool.parameters,
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        }, async (args, extra) => {
          const token = extra.authInfo?.token
          if (!token) throw new Error('Missing MCP bearer token')
          return {
            content: [{ type: 'text', text: await withMcpExecutionContext(token, extra.authInfo?.extra?.mcpAuthContext as McpAuthContext | undefined, () => tool.execute(args, token, {
              requestId: String(extra.requestId),
              sessionId: transport.sessionId,
              clientFingerprint: crypto.createHash('sha256').update(token).digest('hex'),
            })) }],
          }
        })
      }
    }
    register(initialTools)
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let keepAlive: ReturnType<typeof setInterval> | undefined
    let unsubscribe = () => {}
    const cleanup = () => {
      if (closed) return
      closed = true
      if (timer) clearTimeout(timer)
      if (keepAlive) clearInterval(keepAlive)
      request.signal.removeEventListener('abort', cleanup)
      unsubscribe()
      void server.close().catch((error: unknown) => {
        console.warn('[mcp-legacy-sse] server close failed', error instanceof Error ? error.message : 'unknown')
      })
      stream.destroy()
    }
    stream.once('close', cleanup)
    stream.once('error', cleanup)
    request.signal.addEventListener('abort', cleanup, { once: true })
    const channel = `mcp:legacy:session:${transport.sessionId}`
    try {
      unsubscribe = await subscribeLegacySseAcrossProcesses(channel, (message) => {
      if (closed) return
      void (async () => {
        const incoming = JSON.parse(message) as RelayMessage
        let status = 202
        let result = 'Accepted'
        if (incoming.authInfo.clientId !== authInfo.clientId) {
          status = 403
          result = 'SSE session belongs to another user'
        } else {
          try {
            const method = (incoming.body as { method?: unknown } | null)?.method
            const userId = Number(incoming.authInfo.clientId)
            const ctx = incoming.authInfo.extra?.mcpAuthContext as McpAuthContext | undefined
            const initParams = method === 'initialize'
              ? (incoming.body as { params?: { protocolVersion?: unknown; clientInfo?: { name?: unknown; version?: unknown } } }).params
              : undefined
            const initStartedAt = method === 'initialize' ? Date.now() : 0
            if (method === 'initialize') {
              rememberFeedbackClient(incoming.authInfo.token, initParams?.clientInfo?.name, userId)
            }
            if (method === 'tools/list' || method === 'tools/call') {
              const presenceTool = getAgentPresenceTool()
              const actAsAgent = Boolean(ctx && actAsAgentAvailable(ctx))
              const available = await boardAccessCatalog(tools
                .map((tool) => tool.name === presenceTool.name ? presenceTool : tool), ctx)
              const catalog = await appendCodeModeTools(observeFeedbackTools(await appendAgentChatTools(selectMcpTools(available, true, {
                managementPermissions: incoming.authInfo.extra?.managementPermissions as ManagementPermissions | undefined,
                teamScoped: incoming.authInfo.extra?.teamScoped === true,
                agent: incoming.authInfo.extra?.agent === true,
                ...(ctx?.agentId ? { agentRole: await getAgentRole(ctx) } : {}),
                ...(actAsAgent ? { actAsAgent } : {}),
              }, true, true, true, Boolean(ctx?.user?.id), true, true, true, true, false, true), ctx), userId), userId, { agentId: ctx?.agentId })
              const rpcResponse = await withMcpExecutionContext(incoming.authInfo.token, incoming.authInfo.extra?.mcpAuthContext as McpAuthContext | undefined, () => handleStatelessMcpRequest(new Request('http://localhost/mcp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(incoming.body),
              }), incoming.authInfo, catalog, { sessionId: transport.sessionId, surface: 'legacy_sse' }))
              if (rpcResponse.status !== 202) await transport.send(await rpcResponse.json())
            } else {
              await transport.handleMessage(incoming.body, { authInfo: incoming.authInfo })
              if (method === 'initialize') {
                const clientName = feedbackClient(initParams?.clientInfo?.name)
                const clientVersion = typeof initParams?.clientInfo?.version === 'string' ? initParams.clientInfo.version : undefined
                const requestedVersion = typeof initParams?.protocolVersion === 'string' ? initParams.protocolVersion : undefined
                const protocolVersion = negotiateProtocolVersion(requestedVersion)
                try {
                  recordMcpAnalytics({
                    event: '$mcp_initialize',
                    distinctId: crypto.createHash('sha256').update(incoming.authInfo.token).digest('hex'),
                    durationMs: Date.now() - initStartedAt,
                    protocolVersion,
                    serverName: MCP_SERVER_INFO.name,
                    serverVersion: MCP_SERVER_INFO.version,
                    surface: 'legacy_sse',
                    sessionId: transport.sessionId,
                    ...(clientName ? { clientName } : {}),
                    ...(clientVersion ? { clientVersion } : {}),
                  })
                } catch (error) {
                  console.warn('[mcp-legacy-sse] analytics failed', error instanceof Error ? error.message : 'unknown')
                }
              }
            }
          } catch {
            status = 400
            result = 'Invalid message'
          }
        }
        await publishLegacySseAcrossProcesses(incoming.replyChannel, JSON.stringify({ status, body: result }))
      })().catch(() => cleanup())
    }, () => cleanup())
    } catch (error) {
      cleanup()
      throw error
    }
    if (closed) {
      unsubscribe()
      return new Response(null, { status: 204 })
    }
    try {
      await server.connect(transport)
      timer = setTimeout(() => stream.end(), LEGACY_SSE_LIFETIME_MS)
      if (!closed) {
        keepAlive = setInterval(() => {
          if (closed || stream.writableEnded) return
          stream.write(': keepalive\n\n')
        }, LEGACY_SSE_KEEPALIVE_MS)
      }
      if (request.signal.aborted) cleanup()
      const source = Readable.toWeb(stream) as ReadableStream<Uint8Array>
      const sourceReader = source.getReader()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await sourceReader.read()
          if (chunk.done) controller.close()
          else controller.enqueue(chunk.value)
        },
        cancel(reason) {
          cleanup()
          return sourceReader.cancel(reason)
        },
      })
      return new Response(body, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      })
    } catch (error) {
      cleanup()
      throw error
    }
  } catch {
    return new Response('Legacy SSE service unavailable', { status: 503 })
  }
}
