import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import { observeFeedbackTools } from '@/lib/aiFeedback/automatic'
import type { AgentId, UserId } from '@/lib/ids'
import { getAgentRole } from '@/lib/mcp/agents/scopes'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import type { ManagementPermissions } from '@/lib/mcp/managementPermissions'
import { boardAccessCatalog } from './board-access-catalog'
import { appendCodeModeTools } from './code-mode'
import { CALLER_CATALOG_OPTIONS, selectMcpTools } from './consolidated-tools'
import { withMetaToolsOver } from './deferred-tools'
import type { PortableTool } from './stateless-http'
import { getAgentPresenceTool } from './tools/agent-presence.tool'
import { appendAgentChatTools } from './tools/chat-inbox.tool'
import { actAsAgentAvailable } from './utils/actAsAgentCatalog'

export async function buildCallerCatalog(
  tools: readonly PortableTool[],
  authInfo: AuthInfo,
  options: { lean?: boolean } = {},
): Promise<readonly PortableTool[]> {
  const ctx = authInfo.extra?.mcpAuthContext as McpAuthContext | undefined
  const userId = ctx?.user.id ?? Number(authInfo.clientId)
  const presenceTool = getAgentPresenceTool()
  const available = await boardAccessCatalog(
    tools.map((tool) => (tool.name === presenceTool.name ? presenceTool : tool)),
    ctx,
  )
  const selected = selectMcpTools(available, true, {
    managementPermissions: authInfo.extra?.managementPermissions as ManagementPermissions | undefined,
    teamScoped: authInfo.extra?.teamScoped === true,
    agent: authInfo.extra?.agent === true,
    ...(ctx?.agentId ? { agentRole: await getAgentRole(ctx) } : {}),
    ...(ctx && actAsAgentAvailable(ctx) ? { actAsAgent: true } : {}),
  }, CALLER_CATALOG_OPTIONS)
  const withChat = withMetaToolsOver(await appendAgentChatTools(selected, ctx))
  return appendCodeModeTools(observeFeedbackTools(withChat, userId as UserId), userId as UserId, { ...options, agentId: ctx?.agentId as AgentId | null | undefined })
}
