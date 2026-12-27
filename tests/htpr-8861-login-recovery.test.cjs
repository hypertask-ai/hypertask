const test = require('node:test');
const assert = require('node:assert/strict');
const { NextRequest } = require('next/server');
const { load } = require('./task-route-loader.cjs');

function recovery({ session = { userId: 985 }, ownerId = 985, revoked = false, grant = true, race = false } = {}) {
  const writes = [];
  const agent = {
    id: 'existing-agent', userId: ownerId, runtimeType: 'EXTERNAL', runtimeGeneration: 4,
    revokedAt: revoked ? new Date() : null,
    credentialTeamId: 'existing-team', credentialTeamAccessBinding: 'existing-grant',
  };
  const scope = { teamId: agent.credentialTeamId, accessBinding: agent.credentialTeamAccessBinding };
  let mintedScope;
  const auth = {
    agentTokenCredentialFields: () => ({ mcpTokenHash: 'new-hash', mcpTokenJti: 'new-generation', mcpToken: null }),
    createMcpToken: (userId, email, expiry, id, teamScope) => {
      assert.equal(userId, 985);
      assert.equal(id, agent.id);
      mintedScope = teamScope;
      return 'shown-once-fixture';
    },
    checkMcpRateLimit: async () => null,
    managementAgentTokenScope: () => null,
    validateMcpAuth: async () => session && ({ user: { id: session.userId, email: 'qa@example.invalid' }, agentId: session.agentId }),
  };
  const prisma = {
    agent: {
      findFirst: async ({ where }) => Object.entries(where).every(([key, value]) => agent[key] === value) ? agent : null,
      updateMany: async args => {
        if (race) return { count: 0 };
        assert.equal(args.where.userId, ownerId);
        assert.equal(args.where.runtimeGeneration, 4);
        writes.push(args.data);
        return { count: 1 };
      },
    },
    user: { findUnique: async () => ({ email: 'qa@example.invalid' }) },
  };
  const stubs = {
    '@/lib/prisma': { default: prisma },
    '@/lib/auth/getSessionUser': { getSessionUser: async () => session },
    '@/lib/auth/agentTeamScope': { resolveAgentTeamScope: async () => {
      if (!grant) throw new Error('grant removed');
      return scope;
    } },
    '@/lib/mcp/auth': auth,
    '@/lib/mcp/managementKeyTeamScope': { agentWithinTeamWhere: () => ({}) },
  };
  const route = load('src/app/api/agents/[agentId]/mcp-token/route.ts', stubs);
  const rotate = load('src/lib/mcp/agents/rotateToken.ts', stubs);
  const request = () => new NextRequest('https://app.hypertask.ai/api/agents/existing-agent/mcp-token', { method: 'POST' });
  return {
    writes, scope,
    mintedScope: () => mintedScope,
    post: () => route.POST(request(), { params: Promise.resolve({ agentId: agent.id }) }),
    rotate: () => rotate.handleRotateAgentTokenRequest(request(), agent.id),
  };
}

test('owner renews the same agent login once without widening its grant', async () => {
  const f = recovery();
  const response = await f.post();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal((await response.json()).token, 'shown-once-fixture');
  assert.deepEqual(f.mintedScope(), f.scope);
  assert.equal(f.writes.length, 1);
  assert.equal('revokedAt' in f.writes[0], false);
  assert.equal(f.writes[0].mcpToken, null);
  assert.deepEqual(f.writes[0].runtimeGeneration, { increment: 1 });
});

for (const [name, options, expected] of [
  ['another owner cannot recover it', { ownerId: 2343 }, 404],
  ['agent session cannot issue logins', { session: { userId: 985, agentId: 'caller-agent' } }, 401],
  ['signed out cannot issue logins', { session: null }, 401],
  ['removed grant cannot turn into an unbound token', { grant: false }, 403],
  ['concurrent rotation never returns an unusable token', { race: true }, 409],
]) {
  test(name, async () => {
    const f = recovery(options);
    const response = await f.post();
    assert.equal(response.status, expected);
    assert.equal((await response.json()).token, undefined);
    assert.deepEqual(f.writes, []);
  });
}

for (const path of ['post', 'rotate']) {
  test(`${path} refuses to rotate a revoked agent and names the way to turn it on`, async () => {
    const f = recovery({ revoked: true });
    const response = await f[path]();
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.success, false);
    assert.equal(body.token, undefined);
    assert.match(body.error, /turned off/);
    assert.match(body.error, /https:\/\/app\.hypertask\.ai\/agents/);
    assert.equal(f.mintedScope(), undefined);
    assert.deepEqual(f.writes, []);
  });
}

test('CLI owner renewal preserves the stored team binding', async () => {
  const f = recovery();
  const response = await f.rotate();
  assert.equal(response.status, 200);
  assert.deepEqual(f.mintedScope(), f.scope);
  assert.equal(f.writes[0].credentialTeamId, f.scope.teamId);
  assert.equal(f.writes[0].credentialTeamAccessBinding, f.scope.accessBinding);
});

for (const [name, options, status] of [
  ['non-owner', { ownerId: 2343 }, 404],
  ['agent', { session: { userId: 985, agentId: 'caller-agent' } }, 403],
  ['stale grant', { grant: false }, 403],
  ['concurrent rotation', { race: true }, 409],
]) {
  test(`CLI renewal refuses ${name}`, async () => {
    const f = recovery(options);
    const response = await f.rotate();
    assert.equal(response.status, status);
    assert.equal((await response.json()).token, undefined);
    assert.deepEqual(f.writes, []);
  });
}

test('owner recovery is permanent with no safety switch', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  assert.equal(fs.existsSync(path.join(root, 'src/lib/flags/definitions/htpr-8861-agent-login-recovery.ts')), false);
  for (const file of ['src/app/api/agents/[agentId]/mcp-token/route.ts', 'src/app/agents/[agentId]/AgentInstructions.tsx', 'src/app/agents/[agentId]/useAgentDetailLifecycle.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /HTPR_8861|loginRecovery/);
  }
});
