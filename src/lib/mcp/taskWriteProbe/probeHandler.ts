import { parseUserId, type AgentId, type UserId } from "@/lib/ids";
import type { McpAuthContext } from "@/lib/mcp/auth/types";
import { withAgentScopeRequest, prepareAgentScope } from "@/lib/auth/agentScope";
import { NextRequest, NextResponse } from 'next/server'
import type { TaskWriteProbeResult, TaskWriteProbeDeps } from '@/lib/taskCardActions/writeProbe'


type NextResponseOrNull = NextResponse | null

export type TaskWriteProbeHandlerDeps = {
  checkRateLimit: (request: NextRequest) => Promise<NextResponseOrNull>
  validateAuth: (request: NextRequest) => Promise<McpAuthContext | null>
  runProbe: (userId: UserId, options?: TaskWriteProbeDeps) => Promise<TaskWriteProbeResult>
}

export function createTaskWriteProbeHandler(deps: TaskWriteProbeHandlerDeps) {
  return async function GET(request: NextRequest): Promise<NextResponse> {
    return withAgentScopeRequest(request, async () => {
    const rateLimited = await deps.checkRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await deps.validateAuth(request)
    const userId = parseUserId(ctx?.user?.id)
    if (!ctx || !userId.ok || (ctx.agentId && ctx.teamScope === undefined)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized. Invalid or missing authentication token.',
        },
        { status: 401 },
      )
    }

    await prepareAgentScope(userId.value, ctx.agentId)
    const result = await deps.runProbe(userId.value, { agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope })

    const body =
      result.status === 'healthy'
        ? { success: true, probe: result }
        : { success: false, probe: result }

    const status = result.status === 'broken' ? 500 : result.status === 'misconfigured' ? 503 : 200

    return NextResponse.json(body, {
      status,
      headers: { 'Cache-Control': 'private, no-store' },
    })
    })
  }
}

export type TaskWriteProbeProvisionHandlerDeps = {
  checkRateLimit: (request: NextRequest) => Promise<NextResponseOrNull>
  validateAuth: (request: NextRequest) => Promise<McpAuthContext | null>
  ensureFixture: (userId: UserId) => Promise<{ id: number }>
  projectName?: (userId: UserId) => string
}

const noStore = { 'Cache-Control': 'private, no-store' }
const defaultProjectName = (userId: UserId) => `ht-task-write-probe-u${userId}`

export function createTaskWriteProbeProvisionHandler(deps: TaskWriteProbeProvisionHandlerDeps) {
  const resolveProjectName = deps.projectName ?? defaultProjectName
  return async function POST(request: NextRequest): Promise<NextResponse> {
    const rateLimited = await deps.checkRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await deps.validateAuth(request)
    const userId = parseUserId(ctx?.user?.id)
    if (!ctx || !userId.ok) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Invalid or missing authentication token.' },
        { status: 401, headers: noStore },
      )
    }
    if (ctx.agentId !== null || ctx.teamScope != null) {
      return NextResponse.json(
        { success: false, error: 'Provisioning the task-write probe fixture requires a user token.' },
        { status: 403, headers: noStore },
      )
    }

    try {
      const fixture = await deps.ensureFixture(userId.value)
      return NextResponse.json(
        { success: true, fixture: { taskId: fixture.id, projectName: resolveProjectName(userId.value) } },
        { status: 200, headers: noStore },
      )
    } catch (err) {
      return NextResponse.json(
        { success: false, error: err instanceof Error ? err.message : 'Could not provision probe fixture' },
        { status: 409, headers: noStore },
      )
    }
  }
}
