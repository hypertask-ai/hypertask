const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, ORIGIN, SECRET, CLAIMANT, CHALLENGE } = require('./helpers/device-pairing.cjs');

const CLI = { origin: null };
const LOGIN = { claimant: CLAIMANT, challenge: CHALLENGE, clientName: 'Build bot' };

async function headless() {
  const f = fixture();
  f.state.teams.push({ id: 'team-ops', title: 'Ops team' });
  f.state.ownBoards = [{ id: 501, title: 'Ops', name: 'ops-501', teamId: 'team-ops' }];
  f.state.flagsOff.add('htpr-10287-device-login-unpin');
  const started = await f.request('request', LOGIN, CLI);
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const poll = (overrides = {}) => f.request('token', { id: started.data.id, claimant: CLAIMANT, verifier: SECRET, ...overrides }, CLI);
  return { f, started, id: started.data.id, poll };
}

test('a headless agent gets one approval link, then its token for the board the owner picked', async () => {
  const { f, started, id, poll } = await headless();
  assert.deepEqual(Object.keys(started.data).sort(), ['approvalUrl', 'expiresAt', 'id', 'interval']);
  assert.equal(started.data.approvalUrl, `${ORIGIN}/cli-auth?request=${id}`);
  assert.equal(started.data.interval, 5);
  assert.equal(started.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await poll()).data, { error: 'authorization_pending' });
  const status = await f.request('request-status', { id });
  assert.equal(status.data.clientName, 'Build bot');
  assert.deepEqual(status.data.boards, [{ id: 501, title: 'Ops' }]);
  assert.equal((await f.request('request-approve', { id, projectId: 501, agentName: 'Deploy bot' })).data.state, 'APPROVED');
  assert.equal(f.state.agents[0].displayName, 'Deploy bot');
  assert.equal(f.state.agents[0].members.create.projectId, 501);
  assert.equal(f.state.agents[0].credentialTeamId, 'team-ops');
  assert.equal(f.state.boards.length, 0);
  const delivered = await poll();
  assert.deepEqual(delivered.data, { token: `agent-only-test-credential:${f.state.agents[0].id}`, boardUrl: 'https://app.hypertask.ai/projects/project-501' });
  assert.deepEqual((await poll()).data, delivered.data);
});

test('with the device unpin flag on the same login leaves the agent unpinned to any team', async () => {
  const { f, id } = await headless();
  f.state.flagsOff.delete('htpr-10287-device-login-unpin');
  assert.equal((await f.request('request-approve', { id, projectId: 501, agentName: 'Deploy bot' })).status, 200);
  assert.equal(f.state.agents[0].credentialTeamId, null);
  assert.equal(f.state.agents[0].credentialTeamAccessBinding, null);
  assert.equal(f.state.agents[0].boardHomeTeamId, 'team-ops');
});

test('approving without a board creates a new starter board for the agent', async () => {
  const { f, id, poll } = await headless();
  assert.equal((await f.request('request-approve', { id })).status, 200);
  assert.equal(f.state.boards.length, 1);
  assert.equal(f.state.agents[0].displayName, 'Build bot');
  assert.equal(f.state.agents[0].members.create.projectId, f.state.boards[0].id);
  assert.equal((await poll()).status, 200);
});

test('a wrong verifier, a foreign board or another person never gets the agent', async () => {
  const { f, id, poll } = await headless();
  assert.deepEqual((await poll({ verifier: 'x'.repeat(43) })).data, { error: 'invalid_grant' });
  assert.equal((await f.request('request-approve', { id, projectId: 999 })).status, 403);
  assert.equal(f.state.flows[0].ownerId, null);
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  assert.equal((await poll({ verifier: 'x'.repeat(43) })).data.token, undefined);
  f.state.owner = 7;
  for (const action of ['request-status', 'request-approve', 'request-deny']) assert.equal((await f.request(action, { id })).status, 400);
  assert.equal(f.state.agents.length, 1);
});

test('the approval screen and token delivery need the headless login flag', async () => {
  const { f, id, poll } = await headless();
  f.state.flagsOff.add('htpr-9955-headless-agent-login');
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 403);
  f.state.flagsOff.delete('htpr-9955-headless-agent-login');
  f.state.flagsOff.add('htpr-7552-agent-code-signin');
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  f.state.flagsOff.add('htpr-9955-headless-agent-login');
  assert.equal((await poll()).status, 403);
});

test('declining or expiring stops the agent from getting a token', async () => {
  for (const end of ['deny', 'approve-deny', 'expire']) {
    const { f, id, poll } = await headless();
    if (end === 'approve-deny') await f.request('request-approve', { id, projectId: 501 });
    if (end === 'expire') f.state.flows[0].expiresAt = new Date(Date.now() - 1);
    else assert.deepEqual((await f.request('request-deny', { id })).data, { state: 'DENIED' });
    assert.equal((await poll()).data.token, undefined);
    assert.equal((await f.request('request-approve', { id, projectId: 501 })).data.state, undefined);
    assert.equal(f.state.agents.every(agent => agent.revokedAt instanceof Date), true);
  }
});

test('browser actions refuse other sites, bearers, agents and code sign-in flows; requests reject bad input', async () => {
  const { f, id } = await headless();
  assert.equal((await f.request('request-approve', { id }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.request('request-approve', { id }, { authorization: 'Bearer fake' })).status, 403);
  f.state.actor = { userId: 42, agentId: 'other-agent', source: 'legacy' };
  assert.equal((await f.request('request-approve', { id })).status, 403);
  f.state.actor = null;
  const browserFlow = await f.start();
  await f.claim(browserFlow);
  assert.equal((await f.request('request-approve', { id: browserFlow.id })).status, 400);
  assert.equal((await f.request('approve', { id }, browserFlow)).status, 400);
  assert.equal((await f.request('request', { ...LOGIN, ownerId: 42 }, CLI)).status, 400);
  assert.equal((await f.request('request', { ...LOGIN, clientName: 'bad\u0007name' }, CLI)).status, 400);
  assert.equal((await f.request('request-approve', { id, projectId: 'ops' })).status, 400);
  f.state.rate = 11;
  assert.equal((await f.request('request', LOGIN, CLI)).status, 429);
  assert.equal(f.state.agents.length, 0);
});
