import type { McpAuthContext } from "@/lib/mcp/auth/types";
import { withAgentScopeRequest, prepareAgentScope } from "@/lib/auth/agentScope";
import { NextRequest, NextResponse } from 'next/server'
import type { TaskWriteProbeResult, TaskWriteProbeDeps } from '@/lib/taskCardActions/writeProbe'


type NextResponseOrNull = NextResponse | null

export type TaskWriteProbeHandlerDeps = {
  checkRateLimit: (request: NextRequest) => Promise<NextResponseOrNull>
  validateAuth: (request: NextRequest) => Promise<McpAuthContext | null>
  runProbe: (userId: number, options?: TaskWriteProbeDeps) => Promise<TaskWriteProbeResult>
}

export function createTaskWriteProbeHandler(deps: TaskWriteProbeHandlerDeps) {
  return async function GET(request: NextRequest): Promise<NextResponse> {
    return withAgentScopeRequest(request, async () => {
    const rateLimited = await deps.checkRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await deps.validateAuth(request)
    if (!ctx?.user?.id || (ctx.agentId && ctx.teamScope === undefined)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized. Invalid or missing authentication token.',
        },
        { status: 401 },
      )
    }

    await prepareAgentScope(ctx.user.id, ctx.agentId)
    const result = await deps.runProbe(ctx.user.id, { agentId: ctx.agentId, teamScope: ctx.teamScope })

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
  ensureFixture: (userId: number) => Promise<{ id: number }>
  projectName?: (userId: number) => string
}

const noStore = { 'Cache-Control': 'private, no-store' }
const defaultProjectName = (userId: number) => `ht-task-write-probe-u${userId}`

export function createTaskWriteProbeProvisionHandler(deps: TaskWriteProbeProvisionHandlerDeps) {
  const resolveProjectName = deps.projectName ?? defaultProjectName
  return async function POST(request: NextRequest): Promise<NextResponse> {
    const rateLimited = await deps.checkRateLimit(request)
    if (rateLimited) return rateLimited

    const ctx = await deps.validateAuth(request)
    if (!ctx?.user?.id) {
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
      const fixture = await deps.ensureFixture(ctx.user.id)
      return NextResponse.json(
        { success: true, fixture: { taskId: fixture.id, projectName: resolveProjectName(ctx.user.id) } },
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
