import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { handleRotateAgentTokenRequest } from "@/lib/mcp/agents/rotateToken";
import type { NextRequest } from "next/server";
import type { AgentId } from "@/lib/ids";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ agentId: AgentId | string }> },
) {
  return wrapMcpRoute(async (request: NextRequest, context: { params: Promise<{ agentId: AgentId | string }> }) => {
  const { agentId } = await context.params;
  return handleRotateAgentTokenRequest(request, agentId, "management");

  })(request, context)
}
