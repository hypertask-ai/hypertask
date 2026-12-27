import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { projectIdSchema } from '@/lib/ids'
import {
  createAgentForUser,
  handleCreateAgentRequest as handleAgentCreation,
} from "@/lib/mcp/agents/create";
import { handleListAgentsRequest } from "@/lib/mcp/agents/list";
import { handleRevokeAgentRequest } from "@/lib/mcp/agents/revoke";
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { openWebhookSigningKey, sealWebhookSigningKey } from '@/lib/webhooks/signingKeyStore'
import type { NextRequest } from "next/server";
import { z } from 'zod'

const firstBoardSchema = z.object({ project_ids: z.tuple([projectIdSchema]).rest(z.unknown()) })

const createAgentOnce: typeof createAgentForUser = async (request, user, teamScope) => {
  const requestBody: unknown = await request.clone().json().catch(() => {
    console.warn('[MCP create_agent] request body is not valid JSON')
    return null
  })
  const board = firstBoardSchema.safeParse(requestBody)
  return withIdempotentResponse(
    {
      request,
      operation: 'create_agent',
      ctx: { user, agentId: null, teamScope: teamScope ?? null },
      projectId: board.success ? board.data.project_ids[0] : null,
      requestBody,
      seal: (created) => ({ ...created, token: sealWebhookSigningKey(String(created.token)) }),
      open: (created) => ({ ...created, token: openWebhookSigningKey(String(created.token)) }),
    },
    () => createAgentForUser(request, user, teamScope),
  )
}

const handleCreateAgentRequest = (request: NextRequest, authMode: 'management') =>
  handleAgentCreation(request, authMode, createAgentOnce)

export const GET = wrapMcpRoute((request: NextRequest) =>
  handleListAgentsRequest(request, "management"));
export const POST = wrapMcpRoute((request: NextRequest) =>
  handleCreateAgentRequest(request, "management"));
export const DELETE = wrapMcpRoute((request: NextRequest) =>
  handleRevokeAgentRequest(request, "management"));
