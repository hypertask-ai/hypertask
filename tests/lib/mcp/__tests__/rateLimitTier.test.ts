import type { AgentId } from '@/lib/ids'
import assert from 'node:assert/strict'
import {
  classifyMcpRateLimitCount,
  resolveMcpRateLimit,
  type McpAuthContext,
} from '@/lib/mcp/auth'
import { mcpRateLimitBudget, type McpRateLimitBudget } from '@/lib/mcp/auth/rateLimit'

const legacy = mcpRateLimitBudget(false)
const relaxed = mcpRateLimitBudget(true)

const humanCtx: McpAuthContext = {
  user: {
    id: 6,
    email: 'human@example.com',
  },
  agentId: null,
  teamScope: null,
}

function demo() {
  assert.equal(
    classifyMcpRateLimitCount(120, legacy),
    'allow',
    'the strict-tier boundary is allowed without resolving auth'
  )

  assert.equal(
    classifyMcpRateLimitCount(601, legacy),
    'block',
    'a count above the agent-tier boundary is blocked without resolving auth'
  )

  assert.equal(
    classifyMcpRateLimitCount(121, legacy),
    'resolve-tier',
    'the first count above the strict tier requires tier resolution'
  )

  assert.equal(
    classifyMcpRateLimitCount(600, legacy),
    'resolve-tier',
    'the agent-tier boundary still requires tier resolution'
  )

  assert.equal(
    classifyMcpRateLimitCount(600, relaxed),
    'allow',
    'the relaxed strict-tier boundary is allowed without resolving auth'
  )

  assert.equal(
    classifyMcpRateLimitCount(2400, relaxed),
    'resolve-tier',
    'the relaxed agent-tier boundary still requires tier resolution'
  )

  assert.equal(
    classifyMcpRateLimitCount(2401, relaxed),
    'block',
    'a count above the relaxed agent-tier boundary is blocked'
  )

  const inverted: McpRateLimitBudget = { standard: 600, agent: 40 }
  assert.equal(
    classifyMcpRateLimitCount(40, inverted),
    'allow',
    'an agent ceiling below the standard tier admits its own boundary'
  )

  assert.equal(
    classifyMcpRateLimitCount(41, inverted),
    'block',
    'an agent ceiling below the standard tier is enforced'
  )

  const agentCtx: McpAuthContext = {
    user: {
      id: 6,
      email: 'agent-owner@example.com',
    },
    agentId: 'agent-123' as AgentId,
    teamScope: null,
  }
  assert.equal(
    resolveMcpRateLimit(agentCtx, 'any-token-string', relaxed),
    2400,
    'an authenticated agent JWT gets the relaxed agent tier'
  )

  assert.equal(
    resolveMcpRateLimit(humanCtx, 'htk_valid-api-key', relaxed),
    2400,
    'an authenticated htk_ API key gets the relaxed agent tier'
  )

  assert.equal(
    resolveMcpRateLimit(null, 'htk_invalid-api-key', legacy),
    120,
    'an invalid htk_-shaped token stays on the default tier'
  )

  assert.equal(
    resolveMcpRateLimit(humanCtx, 'human-jwt', relaxed),
    600,
    'an authenticated human JWT gets the relaxed strict tier'
  )

  assert.equal(
    resolveMcpRateLimit(humanCtx, 'human-jwt', legacy),
    120,
    'an authenticated human JWT keeps the legacy strict tier when the change is off'
  )

  assert.equal(
    resolveMcpRateLimit(null, 'garbage-token', legacy),
    120,
    'an unauthenticated garbage token stays on the default tier'
  )

  const managementCtx: McpAuthContext = {
    user: {
      id: 6,
      email: 'admin@example.com',
    },
    agentId: null,
    teamScope: null,
    management: {
      keyId: 'management-key-123',
      permissions: {
        data: ['read'],
      },
    },
  }
  assert.equal(
    resolveMcpRateLimit(managementCtx, 'htmk_valid-management-key', legacy),
    120,
    'an authenticated htmk_ management key stays on the default tier'
  )
}

demo()
console.log('rateLimitTier.test.ts: all assertions passed')
