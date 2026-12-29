import assert from 'node:assert/strict'
import type { AgentId, ProjectId } from '../src/lib/ids'
import type { McpAuthContext } from '../src/lib/mcp/auth/types'

async function json(response: Response | null) {
  assert.ok(response, 'expected a rejection response')
  return {
    status: response.status,
    body: (await response.json()) as Record<string, any>,
  }
}

async function demo() {
  process.env.DATABASE_URL =
    'postgresql://unused:unused@localhost:5432/unused'
  process.env.JWT_SECRET =
    'agent-delegation-test-jwt-secret-at-least-32-characters'
  process.env.JWT_ISSUER = 'agent-delegation-test'
  process.env.SESSION_SECRET =
    'agent-delegation-session-secret-at-least-32-characters'

  const [{ default: prisma }, { checkAgentBoardDelegation }] =
    await Promise.all([
      import('@/lib/prisma'),
      import('@/lib/mcp/agents/delegatedAccess'),
    ])

  const prismaMock = prisma as any
  const originalAgentFindUnique = prismaMock.agent.findUnique

  let role: string | undefined = 'admin'
  prismaMock.agent.findUnique = async () => ({
    permissions: role ? { role } : {},
  })

  const ctx: McpAuthContext = {
    teamScope: null,
    user: { id: 6, email: 'owner@example.com' },
    agentId: 'ceo' as AgentId,
  }

  try {
    assert.equal(
      await checkAgentBoardDelegation({ ...ctx, agentId: null }, 'x' as AgentId),
      null
    )

    assert.equal(await checkAgentBoardDelegation(ctx, 'manager' as AgentId), null)
    assert.equal(
      await checkAgentBoardDelegation(ctx, 'dev-1' as AgentId),
      null
    )

    const self = await json(await checkAgentBoardDelegation(ctx, 'ceo' as AgentId, { projectId: 15 as ProjectId }))
    assert.equal(self.status, 403)
    assert.equal(self.body.error, 'Ask a member of board 15 to run: hypertask project invite 15 --user ceo')
    assert.match(self.body.error, /project invite/)
    assert.equal(self.body.code, 'forbidden')

    role = 'write'
    const writer = await json(
      await checkAgentBoardDelegation(ctx, 'manager' as AgentId)
    )
    assert.equal(writer.status, 403)
    assert.equal(writer.body.code, 'insufficient_scope')

  } finally {
    prismaMock.agent.findUnique = originalAgentFindUnique
  }

  console.log('agent-access-delegation.test.ts: all assertions passed')
}

demo().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
