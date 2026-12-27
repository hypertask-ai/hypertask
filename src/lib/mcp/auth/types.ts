import type { AgentId, TeamId } from '@/lib/ids'
import { RefusalError } from '@/lib/api/refusal'
import type { AgentRole } from '@/lib/mcp/agents/scopes'

export type McpAuthContext = {
  user: { id: number; email: string; displayName?: string | null }
  teamScope: AgentTokenTeamScope | null
  agentId: AgentId | string | null
  agentRole?: AgentRole
  agentDisplayName?: string | null
  agentTokenGeneration?: string | null
  agentRuntimeGeneration?: number | null
  management?: {
    keyId: string
    permissions: Record<string, string[]>
    teamId?: TeamId | string
    teamAccessBinding?: string
  }
}

export type AgentTokenTeamScope = {
  teamId: TeamId | string
  accessBinding: string
}

export function managementAgentTokenScope(
  management: McpAuthContext['management']
): AgentTokenTeamScope | undefined {
  if (!management?.teamId) return undefined
  if (!management.teamAccessBinding) {
    throw new RefusalError({
      status: 403,
      reason: 'forbidden',
      message: 'Team-scoped management context has no access binding',
    })
  }
  return {
    teamId: management.teamId,
    accessBinding: management.teamAccessBinding,
  }
}

export type McpAuthFailureSnapshot = {
  verifiedJwt?: import('jsonwebtoken').JwtPayload | null
  user?: { id: number; mcpTokensRevokedAt: Date | null } | null
  revokedToken?: { jti: string } | null
  oauthClient?: { client_id: string } | null
  agent?: { id: string; mcpTokenJti: string | null; revokedAt: Date | null }
}

export type McpAuthTimings = { jwtMs?: number; dbMs?: number }

export type ValidateMcpAuthOptions = {
  boundedLogging?: boolean
  failureSnapshot?: McpAuthFailureSnapshot
  timings?: McpAuthTimings
  deferManagementPermissionCheck?: boolean
}
