import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { handleIdempotentCreateAgentRequest } from '@/lib/mcp/agents/createIdempotent'
import type { NextRequest } from 'next/server'

export const POST = wrapMcpRoute((request: NextRequest) => handleIdempotentCreateAgentRequest(request))