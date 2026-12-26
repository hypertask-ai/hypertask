import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { handleArchiveAgentRequest } from '@/lib/mcp/agents/lifecycleRequests'
import type { NextRequest } from 'next/server'
import type { AgentId } from '@/lib/ids'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ agentId: AgentId | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest, context: { params: Promise<{ agentId: AgentId | string }> }) => {
  const { agentId } = await context.params
  return handleArchiveAgentRequest(request, agentId)

  })(request, context)
}
