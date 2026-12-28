import type { AgentId } from '@/lib/ids'
import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { handleDeleteAgentRequest } from '@/lib/mcp/agents/delete'
import { handleGetAgentRequest } from '@/lib/mcp/agents/get'
import { handlePatchAgentRequest } from '@/lib/mcp/agents/lifecycleRequests'
import {
  authenticateAgentRunRequest,
  createRuntimeAgentRun,
} from '@/lib/agentRuns/service'
import {
  AgentRunInputError,
  parseRuntimeAgentRunInput,
} from '@/lib/agentRuns/model'
import { resolveRuntimeActivityTaskId } from '@/lib/mcp/tasks/resolveActivityBoardNumber'
import { checkMcpRateLimit } from '@/lib/mcp/auth'

const noStore = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })

async function getAgent(
  request: NextRequest,
  context: { params: Promise<Record<'agentId', string>> }
) {
  const { agentId } = await context.params as { agentId: AgentId }
  return handleGetAgentRequest(request, agentId)
}

export const { GET } = { GET: wrapMcpRoute(getAgent) }

export async function POST(
  request: NextRequest,
  context: { params: Promise<Record<'agentId', string>> }
) {
  return wrapMcpRoute(async (request: NextRequest, context: { params: Promise<Record<'agentId', string>> }) => {
  const { agentId } = await context.params
  if (agentId !== 'runs') {
    return noStore({ success: false, error: 'Not found' }, 404)
  }

  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  try {
    const principal = await authenticateAgentRunRequest(request)
    if (!principal) {
      return noStore(
        { success: false, error: 'Invalid or missing authentication' },
        401
      )
    }
    if (principal.source !== 'agent') {
      return noStore(
        { success: false, error: 'Opening runs requires an agent token' },
        403
      )
    }
    const input = parseRuntimeAgentRunInput(
      await request.json().catch((error: unknown) => {
        console.warn('[mcp/agents] Could not parse the agent run request', error instanceof Error ? error.name : 'unknown')
        return null
      })
    )
    const taskId = await resolveRuntimeActivityTaskId(principal, input)
    if (taskId == null) return noStore({ success: false, error: 'Task not found' }, 404)
    const run = await createRuntimeAgentRun(principal, {
      taskId,
      title: input.title,
      source: input.source,
    })
    if (!run) return noStore({ success: false, error: 'Task not found' }, 404)
    return noStore({ success: true, run }, 201)
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return noStore({ success: false, error: error.message }, 404)
    if (error instanceof AgentRunInputError) {
      return noStore({ success: false, error: error.message }, 400)
    }
    reportMcpOperationCrash(request, error)
    return noStore({ success: false, error: 'Failed to open agent run' }, 500)
  }

  })(request, context)
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<Record<'agentId', string>> }
) {
  return wrapMcpRoute(async (request: NextRequest, context: { params: Promise<Record<'agentId', string>> }) => {
  const { agentId } = await context.params as { agentId: AgentId }
  return handleDeleteAgentRequest(request, agentId)

  })(request, context)
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<Record<'agentId', string>> }
) {
  return wrapMcpRoute(async (request: NextRequest, context: { params: Promise<Record<'agentId', string>> }) => {
  const { agentId } = await context.params as { agentId: AgentId }
  return handlePatchAgentRequest(request, agentId)

  })(request, context)
}
