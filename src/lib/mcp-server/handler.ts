import { boardAccessCatalog } from "./board-access-catalog";
import { observeFeedbackTools, queueMcpAuthFailure } from '@/lib/aiFeedback/automatic'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import jwt from 'jsonwebtoken'
import { MCP_TOOLS } from './tools'
import { getAgentPresenceTool } from './tools/agent-presence.tool'
import { handleLegacySseRequest, isLegacySseRequest } from './legacy-sse'
import { recordLegacyMcpRequest } from '@/lib/telemetry/mcpSseAnalytics'
import {
  McpAttachmentRequestBodyError,
  readRequestBytesWithCap,
} from '@/lib/mcp/attachments/readRequestBody'
import { MCP_ATTACHMENT_MAX_REQUEST_BYTES } from '@/lib/mcp/attachments/constants'
import { checkMcpRateLimit, extractBearerToken, validateMcpAuth } from '@/lib/mcp/auth'
import { hasAnyManagementPermission } from '@/lib/mcp/managementPermissions'
import { resolvePortableTools } from './listQueryContract'
import { selectMcpTools } from './consolidated-tools'
import { appendCodeModeTools, isLeanCodeModeRequest } from './code-mode'
import { appendAgentChatTools } from './tools/chat-inbox.tool'
import { getAgentRole } from '@/lib/mcp/agents/scopes'
import { releaseFlagSnapshotUnless, upstashFlagAudience, withFeatureFlagSnapshot as withUpstashFlagAudience } from '@/lib/flags/modeCache'
import { actAsAgentAvailable } from './utils/actAsAgentCatalog'
import type { ManagementPermissions } from '@/lib/mcp/managementPermissions'
import { NextRequest } from 'next/server'
import { withMcpExecutionContext } from '@/lib/mcp/operationContext'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { handleMcpHttp } from './mcp-http'
import {
  handleStatelessMcpRequest,
  mcpRateLimitedResponse,
  mcpUnauthorizedResponse,
  type PortableTool,
} from './stateless-http'

async function verifyToken(_request: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined

  const headers = new Headers(_request.headers)
  headers.set('Authorization', `Bearer ${bearerToken}`)
  const request = new NextRequest(_request.url, {
    method: _request.method,
    headers,
  })
  const ctx = await validateMcpAuth(request, {
    deferManagementPermissionCheck: true,
  })
  if (!ctx) return undefined

  if (ctx.management) {
    if (!hasAnyManagementPermission(ctx.management.permissions)) return undefined
    return {
      token: bearerToken,
      clientId: String(ctx.user.id),
      scopes: ['mcp:management'],
      extra: { managementPermissions: ctx.management.permissions, teamScoped: Boolean(ctx.management.teamId), mcpAuthContext: ctx },
    }
  }

  const decoded = jwt.decode(bearerToken)
  const expiresAt =
    decoded && typeof decoded !== 'string' && typeof decoded.exp === 'number'
      ? decoded.exp
      : undefined
  return {
    token: bearerToken,
    clientId: String(ctx.user.id),
    scopes: ['mcp:full'],
    expiresAt,
    extra: { agent: Boolean(ctx.agentId), mcpAuthContext: ctx },
  }
}

function transportCallerKey(request: Request, bearer: string | null, ctx: McpAuthContext | undefined): string {
  if (ctx?.agentId) return `mcp-http:agent:${ctx.agentId}`
  if (ctx) return `mcp-http:${bearer?.startsWith('htk_') ? 'cli' : 'user'}:${ctx.user.id}`
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip')
  return `mcp-http:ip:${ip ?? 'unknown'}`
}

async function boundMcpRequest(request: Request): Promise<Request> {
  if (request.method !== 'POST' || !request.body) return request
  const body = await readRequestBytesWithCap(
    request,
    MCP_ATTACHMENT_MAX_REQUEST_BYTES
  )
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
    signal: request.signal,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' })
}

const portableTools = MCP_TOOLS as PortableTool[]
function optionsPortableTools() {
  return portableTools
}

export async function mcpHandler(request: Request): Promise<Response> {
  const timestamp = new Date()
  let telemetryUserId: number | undefined
  try {
    let working = request
    try {
      working = await boundMcpRequest(request)
    } catch (error) {
      if (!(error instanceof McpAttachmentRequestBodyError)) throw error
      return Response.json(
        {
          jsonrpc: '2.0',
          error: { code: -32600, message: error.message },
          id: null,
        },
        { status: error.status }
      )
    }

    if (working.method === 'OPTIONS') {
      return handleStatelessMcpRequest(working, null, optionsPortableTools())
    }

    const bearer = extractBearerToken(working.headers.get('Authorization'))
    const authInfo = await verifyToken(working, bearer ?? undefined)
    const callerContext = authInfo?.extra?.mcpAuthContext as McpAuthContext | undefined
    const callerKey = transportCallerKey(working, bearer, callerContext)
    const limited = await checkMcpRateLimit(new NextRequest(working.url, { headers: working.headers }), async () => callerContext ?? null, callerKey)
    if (limited) return mcpRateLimitedResponse(limited.headers.get('Retry-After') ?? '60')
    if (!authInfo) {
      if (bearer) queueMcpAuthFailure(working)
      return mcpUnauthorizedResponse(working)
    }

    const userId = Number(authInfo.clientId)
    if (Number.isFinite(userId)) telemetryUserId = userId
    const ctx = authInfo.extra?.mcpAuthContext as McpAuthContext
    const audience = upstashFlagAudience(bearer, ctx?.agentId)
    const serve = async () => {
      const presenceTool = getAgentPresenceTool()
      const resolvedTools = resolvePortableTools(MCP_TOOLS as PortableTool[]).map((tool) =>
        tool.name === presenceTool.name ? presenceTool : tool,
      )
      const actAsAgent = actAsAgentAvailable(ctx)
      const availableTools = await boardAccessCatalog(resolvedTools, ctx)
      const portableTools = await appendCodeModeTools(observeFeedbackTools(await appendAgentChatTools(selectMcpTools(
        availableTools,
        true,
        {
          managementPermissions: authInfo.extra?.managementPermissions as ManagementPermissions | undefined,
          teamScoped: authInfo.extra?.teamScoped === true,
          agent: authInfo.extra?.agent === true,
          ...(ctx.agentId ? { agentRole: await getAgentRole(ctx) } : {}),
          ...(actAsAgent ? { actAsAgent } : {}),
        },
        true,
        true,
        true,
        Boolean(ctx?.user?.id),
        true,
        true,
        true,
        true,
        true,
        true,
      ), ctx), ctx.user.id), ctx.user.id, { lean: isLeanCodeModeRequest(working) })
      if (isLegacySseRequest(working)) {
        return handleLegacySseRequest(working, authInfo, resolvedTools, portableTools)
      }

      return withMcpExecutionContext(authInfo.token, authInfo.extra?.mcpAuthContext as McpAuthContext, () =>
        handleMcpHttp(working, {
          authenticate: async () => authInfo,
          tools: portableTools,
          unknownToolHint: true,
        }),
      )
    }
    if (audience) {
      const skipUpstash = await withUpstashFlagAudience(
        () => Promise.resolve(true),
        audience,
      )
      releaseFlagSnapshotUnless(skipUpstash)
      if (skipUpstash) return await withUpstashFlagAudience(() => serve(), audience)
    }
    return await serve()
  } finally {
    recordLegacyMcpRequest(request, telemetryUserId, timestamp)
  }
}
