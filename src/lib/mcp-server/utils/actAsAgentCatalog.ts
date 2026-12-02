import type { McpAuthContext } from '@/lib/mcp/auth/types'

export function actAsAgentAvailable(ctx: McpAuthContext): boolean {
  return !ctx.agentId && !ctx.management
}
