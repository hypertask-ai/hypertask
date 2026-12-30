import { createHash } from 'crypto'
import type { AgentId, UserId } from "@/lib/ids"
import { recordMcpCliVersion } from '@/lib/telemetry/mcpCliAnalytics'
import { identifyMcpCli } from './cliVersion'

export { cliRuntimeFor, cliUpgradeNotice, identifyMcpCli, isCliOutdated } from './cliVersion'
export type { McpCliClient, McpCliIdentity, McpCliRuntime } from './cliVersion'

type McpCliAuthContext = {
  user: { id: number }
  agentId: AgentId | null
}

export function logMcpCliUsage(
  request: Pick<Request, 'headers' | 'method' | 'url'>,
  token: string,
  context: McpCliAuthContext,
  log: typeof console.info = console.info,
): void {
  const identity = identifyMcpCli(request.headers.get('User-Agent'), request.headers.get('X-CLI-Version'))
  if (!identity) return

  const tokenFingerprint = createHash('sha256').update(token).digest('hex')
  log('[MCP CLI Usage]', {
    event: 'mcp_cli_usage',
    ...identity,
    tokenFingerprint,
    userId: context.user.id,
    agentId: context.agentId,
    method: request.method,
    path: new URL(request.url).pathname,
  })
  recordMcpCliVersion(identity, tokenFingerprint, context.user.id as UserId, context.agentId)
}
