import type { ProjectId, UserId, AgentId } from '@/lib/ids'
import { NextRequest, NextResponse } from 'next/server'

import type { McpAuthContext } from '@/lib/mcp/auth'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { parseInt32IdOrNaN } from '@/lib/mcp/parseInt32Id'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { validateProjectAccess } from '@/lib/mcp/tasks/services'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG } from '@/lib/flags/definitions/htpr-7515-connect-github-per-board'
import {
  BoardGithubSettingsError,
  getBoardGithubSettings,
  saveBoardGithubRepositories,
} from '@/lib/github/boardRepositories'

function unauthorized() {
  return NextResponse.json({ success: false, error: 'Unauthorized. Invalid or missing authentication token.' }, { status: 401 })
}

function parseProjectId(raw: string): number | null {
  const id = parseInt32IdOrNaN(raw)
  return Number.isNaN(id) ? null : id
}

async function scopeRefusal(ctx: McpAuthContext, projectId: ProjectId | number) {
  if (!ctx.agentId) return null
  const access = await validateProjectAccess(projectId as ProjectId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope)
  if (!access.error) return null
  return NextResponse.json({ success: false, error: access.error.message }, { status: access.error.status })
}

async function flagRefusal(userId: UserId | number) {
  if (await isFeatureEnabled(HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG, userId)) return null
  return NextResponse.json({ success: false, error: 'not_found' }, { status: 404 })
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

function settingsRefusal(error: BoardGithubSettingsError) {
  return NextResponse.json({
    success: false,
    error: error.error,
    ...(error.repositoryIds ? { repositoryIds: error.repositoryIds } : {}),
  }, { status: error.status })
}

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ projectId: `${ProjectId}` | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
    const { projectId: rawId } = await props.params
    try {
      const rateLimited = await checkMcpRateLimit(request)
      if (rateLimited) return rateLimited
      const ctx = await validateMcpAuth(request)
      if (!ctx) return unauthorized()

      const projectId = parseProjectId(rawId)
      const [refusalResult, outOfScopeResult] = await Promise.allSettled([
        flagRefusal(ctx.user.id),
        projectId !== null ? scopeRefusal(ctx, projectId) : Promise.resolve(null),
      ])
      const refusal = settledValue(refusalResult)
      if (refusal) return refusal

      if (projectId === null) {
        return NextResponse.json({ success: false, error: 'Invalid project ID', code: 'invalid_field' }, { status: 400 })
      }
      const outOfScope = settledValue(outOfScopeResult)
      if (outOfScope) return outOfScope

      const settings = await getBoardGithubSettings(
        ctx.user.id as UserId,
        projectId as ProjectId,
        ctx.teamScope ? { allowedTeamId: ctx.teamScope.teamId } : undefined
      )
      return NextResponse.json({ success: true, ...settings })
    } catch (error) {
      if (error instanceof BoardGithubSettingsError) return settingsRefusal(error)
      reportMcpOperationCrash(request, error)
      return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
    }
  })(request)
}

export async function PUT(
  request: NextRequest,
  props: { params: Promise<{ projectId: `${ProjectId}` | string }> }
) {
  return wrapMcpRoute(async (request: NextRequest) => {
    const { projectId: rawId } = await props.params
    try {
      const rateLimited = await checkMcpRateLimit(request)
      if (rateLimited) return rateLimited
      const ctx = await validateMcpAuth(request)
      if (!ctx) return unauthorized()
      const roleRefusal = await requireAgentWriteRole(ctx)
      if (roleRefusal) return roleRefusal

      const projectId = parseProjectId(rawId)
      const [refusalResult, outOfScopeResult] = await Promise.allSettled([
        flagRefusal(ctx.user.id),
        projectId !== null ? scopeRefusal(ctx, projectId) : Promise.resolve(null),
      ])
      const refusal = settledValue(refusalResult)
      if (refusal) return refusal

      if (projectId === null) {
        return NextResponse.json({ success: false, error: 'Invalid project ID', code: 'invalid_field' }, { status: 400 })
      }
      const outOfScope = settledValue(outOfScopeResult)
      if (outOfScope) return outOfScope

      let body: unknown
      try {
        body = await request.json()
      } catch {
        return NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 })
      }

      const settings = await saveBoardGithubRepositories(
        ctx.user.id as UserId,
        projectId as ProjectId,
        body,
        ctx.teamScope ? { allowedTeamId: ctx.teamScope.teamId } : undefined
      )
      return NextResponse.json({ success: true, ...settings })
    } catch (error) {
      if (error instanceof BoardGithubSettingsError) return settingsRefusal(error)
      reportMcpOperationCrash(request, error)
      return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
    }
  })(request)
}
