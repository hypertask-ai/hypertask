import { agentIdSchema, userIdSchema } from "@/lib/identity"
import type { AgentId, TeamId, UserId } from "@/lib/ids";
import {
  isVisibilityOnlyBody,
  setOwnedAgentVisibility,
} from '@/lib/agents/visibility'
import { clearAgentRuntimeSnapshot } from '@/lib/agents/runtimeState'
import { resolveAgentTeamScope } from '@/lib/auth/agentTeamScope'
import { isFeatureEnabled } from '@/lib/flags'
import { isManagerClassAgentName, MANAGER_NAME_LOCKED_ERROR } from '@/lib/flags/managerLease'
import { HTPR_9364_AGENT_SELF_PROFILE_FLAG } from '@/lib/flags/definitions/htpr-9364-agent-self-profile'
import {
  agentTokenCredentialFields,
  checkMcpRateLimit,
  createMcpToken,
  managementAgentTokenScope,
  validateMcpAuth,
} from '@/lib/mcp/auth'
import { checkAgentBoardDelegation } from '@/lib/mcp/agents/delegatedAccess'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { hasManagementWritePermission } from '@/lib/mcp/managementPermissions'
import { agentWithinTeamWhere } from '@/lib/mcp/managementKeyTeamScope'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import prisma from '@/lib/prisma'
import { getAccessibleAgentBoard } from '@/utils/controllers/agents/boardMembers'
import { NextRequest, NextResponse } from 'next/server'
import {
  AgentBoardUpdateError,
  parseAgentBoardUpdateBody,
  updateOwnedAgentBoards,
  type AgentBoardUpdateDatabase,
} from './updateBoards'
import {
  LIFECYCLE_SELECT,
  archiveOwnedAgent,
  launchOwnedAgent,
  renameOwnedAgent,
  type AgentLifecycleDatabase,
  type AgentLifecycleDeps,
  type AgentLifecycleRow,
  type AgentLifecycleRecord,
} from './lifecycle'
import { deleteAgentPicture, parseAgentPicture, storeAgentPicture } from './agentPicture'

type AgentPatchBody = {
  revoked?: unknown
  archived?: unknown
  display_name?: unknown
  picture?: unknown
  add_project_ids?: unknown
  remove_project_ids?: unknown
  visibility?: unknown
}

export const agentLifecycleDeps: AgentLifecycleDeps = {
  mintToken: (userId, email, agentId, teamScope) =>
    createMcpToken(userId as number as UserId, email, undefined, agentId as string as AgentId, teamScope),
  clearRuntime: (agentId) => clearAgentRuntimeSnapshot(agentId as string as AgentId),
  credentialFields: (token) => agentTokenCredentialFields(token),
  resolveTeamScope: (userId, agent) => resolveAgentTeamScope(userId, agent),
}

const notFound = () =>
  NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 })

const SELF_PROFILE_FIELDS = new Set(['display_name', 'picture'])

const isSelfProfileBody = (body: AgentPatchBody) => {
  const keys = Object.keys(body)
  return keys.length > 0 && keys.every((key) => SELF_PROFILE_FIELDS.has(key))
}

const displayNameError = (message: string) =>
  NextResponse.json(buildFieldError('invalid_field', 'display_name', message), { status: 400 })

function readDisplayName(value: unknown): string | NextResponse {
  if (typeof value !== 'string') return displayNameError('display_name must be a string')
  const displayName = value.trim()
  if (displayName.length < 1 || displayName.length > 60) {
    return displayNameError('display_name must be between 1 and 60 characters')
  }
  return displayName
}

export async function handleArchiveAgentRequest(
  request: NextRequest,
  rawAgentId: string
): Promise<NextResponse> {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request, {
    deferManagementPermissionCheck: true,
  })
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }
  if (ctx.agentId) {
    return NextResponse.json(
      { success: false, error: 'Agents cannot manage agents' },
      { status: 403 }
    )
  }
  if (
    ctx.management &&
    !hasManagementWritePermission(ctx.management.permissions)
  ) {
    return NextResponse.json(
      {
        success: false,
        error: 'Management key does not have permission to manage agents',
      },
      { status: 403 }
    )
  }

  const agentId = rawAgentId.trim()
  if (!agentId) {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'agent_id',
        'agent_id must be a non-empty string'
      ),
      { status: 400 }
    )
  }

  const agentScope = ctx.management?.teamId
    ? agentWithinTeamWhere(ctx.management.teamId as TeamId)
    : {}

  try {
    const archived = await archiveOwnedAgent(
      prisma,
      userIdSchema.parse(ctx.user.id),
      agentIdSchema.parse(agentId),
      true,
      agentScope
    )
    if (archived.status === 'not_found') return notFound()

    return NextResponse.json({
      success: true,
      agent: describe(archived.agent),
    })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function handlePatchAgentRequest(
  request: NextRequest,
  rawAgentId: string
): Promise<NextResponse> {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request, {
    deferManagementPermissionCheck: true,
  })
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }
  if (
    ctx.management &&
    !hasManagementWritePermission(ctx.management.permissions)
  ) {
    return NextResponse.json(
      {
        success: false,
        error: 'Management key does not have permission to manage agents',
      },
      { status: 403 }
    )
  }

  const requested = rawAgentId.trim()
  if (requested === 'self' && !ctx.agentId) return notFound()
  const agentId = requested === 'self' ? String(ctx.agentId) : requested
  if (!agentId) {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'agent_id',
        'agent_id must be a non-empty string'
      ),
      { status: 400 }
    )
  }

  const agentScope = ctx.management?.teamId
    ? agentWithinTeamWhere(ctx.management.teamId as TeamId)
    : {}

  let body: AgentPatchBody
  try {
    body = (await request.json()) as AgentPatchBody
  } catch {
    return NextResponse.json(
      buildFieldError('invalid_field', 'body', 'Request body must be valid JSON'),
      { status: 400 }
    )
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      buildFieldError('invalid_field', 'body', 'Request body must be a JSON object'),
      { status: 400 }
    )
  }

  if (ctx.agentId && isSelfProfileBody(body)) {
    const ownerId = ctx.user.id
    const selfProfileEnabled = await isFeatureEnabled(HTPR_9364_AGENT_SELF_PROFILE_FLAG, ownerId)
    if (selfProfileEnabled) {
      if (agentId !== ctx.agentId) {
        return NextResponse.json(
          { success: false, error: 'Agents can only change their own name and picture' },
          { status: 403 }
        )
      }
      return updateOwnAgentProfile(ownerId as UserId, agentId as AgentId, body)
    }
  }

  const wantsLaunch = body.revoked !== undefined
  const wantsArchive = body.archived !== undefined
  const wantsRename = body.display_name !== undefined
  const wantsVisibility = body.visibility !== undefined
  const wantsBoardUpdate =
    body.add_project_ids !== undefined || body.remove_project_ids !== undefined
  const otherUpdates = wantsLaunch || wantsArchive || wantsRename || wantsVisibility
  if (ctx.agentId && (!wantsBoardUpdate || otherUpdates)) {
    return NextResponse.json(
      { success: false, error: 'Agents cannot manage agents' },
      { status: 403 }
    )
  }
  if (wantsBoardUpdate) {
    if (wantsLaunch || wantsArchive || wantsRename || wantsVisibility) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'body',
          'Board membership changes cannot be combined with other agent updates'
        ),
        { status: 400 }
      )
    }
    try {
      const input = parseAgentBoardUpdateBody({ ...body, agent_id: agentId })
      const selfJoin = ctx.agentId === agentId &&
        input.addProjectIds.length > 0 &&
        input.removeProjectIds.length === 0
      const delegationError = selfJoin ? null : await checkAgentBoardDelegation(ctx, agentId as AgentId, {
        addProjectIds: input.addProjectIds,
        removeProjectIds: input.removeProjectIds,
      })
      if (delegationError) return delegationError
      const result = await updateOwnedAgentBoards(
        prisma as unknown as AgentBoardUpdateDatabase,
        (id, userId, db) => getAccessibleAgentBoard(id, userId, selfJoin ? null : ctx.agentId, ctx.teamScope, db),
        ctx.user.id as UserId,
        input,
        ctx.teamScope?.teamId as TeamId | undefined ?? ctx.management?.teamId as TeamId | undefined,
        selfJoin ? undefined : ctx.agentId as AgentId | null ?? undefined,
        selfJoin,
      )
      if (ctx.agentId) {
        console.info(
          '[MCP Update Agent Boards] delegated',
          JSON.stringify({
            actingAgentId: ctx.agentId,
            ownerUserId: ctx.user.id,
            targetAgentId: result.agentId,
            add: input.addProjectIds,
            remove: input.removeProjectIds,
            added: result.addedProjects,
            removed: result.removedProjects,
          })
        )
      }
      return NextResponse.json({
        success: true,
        agent: { id: result.agentId, project_ids: result.projectIds },
        changes: {
          added_projects: result.addedProjects,
          removed_projects: result.removedProjects,
        },
        ...(ctx.agentId ? { acted_by: { agent_id: ctx.agentId } } : {}),
      })
    } catch (error) {
      if (error instanceof AgentBoardUpdateError) {
        return NextResponse.json(
          {
            success: false,
            error: error.message,
            ...(error.status === 403 ? { code: error.refusal.reason } : {}),
            ...(error.field ? { field: error.field } : {}),
          },
          { status: error.status }
        )
      }
      reportMcpOperationCrash(request, error)
      return NextResponse.json(
        { success: false, error: 'Internal server error' },
        { status: 500 }
      )
    }
  }
  if (wantsVisibility) {
    if (wantsLaunch || wantsArchive || wantsRename) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'visibility',
          'Visibility cannot be combined with other agent updates'
        ),
        { status: 400 }
      )
    }
    if (!isVisibilityOnlyBody(body)) {
      return NextResponse.json(
        buildFieldError(
          'invalid_field',
          'visibility',
          'Send visibility TEAM or PRIVATE as the only field in the body'
        ),
        { status: 400 }
      )
    }
    const result = await setOwnedAgentVisibility(
      agentId as AgentId,
      ctx.user.id as UserId,
      body.visibility,
      agentScope
    )
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.status }
      )
    }
    const row = await prisma.agent.findFirst({
      where: { id: agentId, userId: ctx.user.id, ...agentScope },
      select: LIFECYCLE_SELECT,
    })
    if (!row) return notFound()
    return NextResponse.json({
      success: true,
      agent: { ...describe(row), visibility: result.visibility },
      ...(result.warning ? { warning: result.warning } : {}),
    })
  }
  if (!wantsLaunch && !wantsArchive && !wantsRename) {
    return NextResponse.json(
      buildFieldError(
        'missing_field',
        'body',
        'Send display_name to rename the agent, revoked=false to switch it on, or archived to file it away'
      ),
      { status: 400 }
    )
  }
  if (wantsLaunch && body.revoked !== false) {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'revoked',
        'Only revoked=false is accepted here; use POST /api/mcp/agents/revoke to switch an agent off'
      ),
      { status: 400 }
    )
  }
  if (wantsArchive && typeof body.archived !== 'boolean') {
    return NextResponse.json(
      buildFieldError('invalid_field', 'archived', 'archived must be a boolean'),
      { status: 400 }
    )
  }
  let displayName: string | undefined
  if (wantsRename) {
    const parsed = readDisplayName(body.display_name)
    if (parsed instanceof NextResponse) return parsed
    displayName = parsed
  }

  const database: AgentLifecycleDatabase = prisma
  let currentAgent: AgentLifecycleRow | undefined
  let alreadyRunning = false
  let token: string | null = null

  if (wantsArchive) {
    const archived = await archiveOwnedAgent(
      database,
      userIdSchema.parse(ctx.user.id),
      agentIdSchema.parse(agentId),
      body.archived as boolean,
      agentScope
    )
    if (archived.status === 'not_found') return notFound()
    currentAgent = archived.agent
  }

  if (wantsLaunch) {
    const result = await launchOwnedAgent(
      database,
      agentLifecycleDeps,
      userIdSchema.parse(ctx.user.id),
      agentIdSchema.parse(agentId),
      agentScope,
      managementAgentTokenScope(ctx.management)
    )
    if (result.status === 'not_found') return notFound()
    if (result.status === 'runtime_invalidation_failed') {
      return NextResponse.json(
        {
          success: false,
          error: 'Could not clear the previous runtime state. Try again.',
        },
        { status: 503 }
      )
    }
    if (result.status === 'owner_missing') {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      )
    }
    if (result.status === 'invalid_team_grant') {
      return NextResponse.json(
        { success: false, error: 'Agent team grant is no longer valid' },
        { status: 403 }
      )
    }
    currentAgent = result.agent
    alreadyRunning = result.alreadyRunning
    token = result.token
  }

  if (wantsRename) {
    const renamed = await renameOwnedAgent(
      database,
      userIdSchema.parse(ctx.user.id),
      agentIdSchema.parse(agentId),
      displayName!,
      agentScope
    )
    if (renamed.status === 'not_found') return notFound()
    currentAgent = renamed.agent
  }

  if (!currentAgent) return notFound()

  return NextResponse.json({
    success: true,
    agent: describe(currentAgent),
    ...(wantsLaunch ? { already_running: alreadyRunning } : {}),
    ...(token ? { token } : {}),
  })
}

function describe(agent: AgentLifecycleRecord) {
  return {
    id: agent.id,
    display_name: agent.displayName,
    revoked: agent.revokedAt !== null,
    revoked_at: agent.revokedAt?.toISOString() ?? null,
    archived: agent.archivedAt !== null,
    archived_at: agent.archivedAt?.toISOString() ?? null,
    runtime_type: agent.runtimeType,
    has_token: Boolean(agent.mcpTokenJti),
  }
}

async function updateOwnAgentProfile(
  userId: UserId,
  agentId: AgentId,
  body: AgentPatchBody
): Promise<NextResponse> {
  const data: { displayName?: string; photoURL?: string } = {}
  if (body.display_name !== undefined) {
    const displayName = readDisplayName(body.display_name)
    if (displayName instanceof NextResponse) return displayName
    data.displayName = displayName
  }
  const picture =
    body.picture === undefined ? null : parseAgentPicture(body.picture)
  if (picture && !picture.ok) {
    return NextResponse.json(
      buildFieldError('invalid_field', picture.field, picture.message),
      { status: 400 }
    )
  }

  const where = { id: agentId, userId }
  const existing = await prisma.agent.findFirst({ where, select: { displayName: true, photoURL: true } })
  if (!existing) return notFound()
  if (data.displayName !== undefined &&
    [data.displayName, existing.displayName].some(isManagerClassAgentName)) {
    return NextResponse.json(
      { success: false, error: MANAGER_NAME_LOCKED_ERROR },
      { status: 403 }
    )
  }
  if (picture) data.photoURL = await storeAgentPicture(agentId, picture.picture)

  let agent: AgentLifecycleRecord | undefined
  try {
    ;[agent] = await prisma.agent.updateManyAndReturn({ where, data, select: LIFECYCLE_SELECT })
  } finally {
    if (data.photoURL) {
      await deleteAgentPicture(agentId, agent ? existing.photoURL : data.photoURL)
    }
  }
  if (!agent) return notFound()
  return NextResponse.json({
    success: true,
    agent: { ...describe(agent), photo_url: agent.photoURL },
  })
}
