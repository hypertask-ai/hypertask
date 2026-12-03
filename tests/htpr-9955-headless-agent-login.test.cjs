const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, ORIGIN, SECRET, CLAIMANT, CHALLENGE } = require('./helpers/device-pairing.cjs');

const HEADLESS_FLAG = 'htpr-9955-headless-agent-login';
const CLI = { origin: null };

function headless() {
  const f = fixture();
  f.state.teams.push({ id: 'team-ops', title: 'Ops team' });
  f.state.ownBoards = [{ id: 501, title: 'Ops', name: 'ops-501', teamId: 'team-ops' }];
  return f;
}

async function requestLogin(f, overrides = {}) {
  const result = await f.request('request', { claimant: CLAIMANT, challenge: CHALLENGE, clientName: 'Build bot', ...overrides }, CLI);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result;
}

const poll = (f, id, overrides = {}) => f.request('token', { id, claimant: CLAIMANT, verifier: SECRET, ...overrides }, CLI);

test('a headless agent gets one approval link and its token after the owner approves an existing board', async () => {
  const f = headless();
  const started = await requestLogin(f);
  const { id } = started.data;
  assert.equal(started.data.approvalUrl, `${ORIGIN}/cli-auth?request=${id}`);
  assert.equal(started.data.interval, 5);
  assert.ok(Date.parse(started.data.expiresAt) > Date.now() + 290_000);
  assert.equal(started.response.headers.get('cache-control'), 'no-store');
  assert.equal(started.response.headers.get('referrer-policy'), 'no-referrer');

  const pending = await poll(f, id);
  assert.equal(pending.status, 400);
  assert.deepEqual(pending.data, { error: 'authorization_pending' });

  const status = await f.request('request-status', { id });
  assert.equal(status.status, 200);
  assert.deepEqual(Object.keys(status.data).sort(), ['boards', 'clientName', 'expiresAt', 'id', 'state']);
  assert.equal(status.data.clientName, 'Build bot');
  assert.deepEqual(status.data.boards, [{ id: 501, title: 'Ops' }]);

  const approved = await f.request('request-approve', { id, projectId: 501, agentName: 'Deploy bot' });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.state, 'APPROVED');
  assert.equal(approved.data.boardUrl, '/projects/project-501');
  assert.equal(JSON.stringify(approved.data).includes('agent-only-test-credential'), false);
  assert.equal(f.state.agents.length, 1);
  assert.equal(f.state.agents[0].displayName, 'Deploy bot');
  assert.equal(f.state.agents[0].members.create.projectId, 501);
  assert.equal(f.state.agents[0].credentialTeamId, 'team-ops');
  assert.equal(f.state.teams.length, 1);
  assert.equal(f.state.boards.length, 0);

  const delivered = await poll(f, id);
  assert.equal(delivered.status, 200);
  assert.deepEqual(delivered.data, {
    token: `agent-only-test-credential:${f.state.agents[0].id}`,
    agentId: f.state.agents[0].id,
    agentName: 'Deploy bot',
    boardId: 501,
    boardUrl: 'https://app.hypertask.ai/projects/project-501',
  });
  assert.deepEqual((await poll(f, id)).data, delivered.data);

  await f.domain.acknowledgeDevicePairing(f.state.agents[0].id, f.state.flows[0].tokenGeneration);
  const connected = await f.request('request-status', { id });
  assert.equal(connected.data.state, 'CONNECTED');
  assert.equal(connected.data.boardUrl, '/projects/project-501');
});

test('approving without a board creates a new starter board for the agent', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  const approved = await f.request('request-approve', { id });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(f.state.teams.length, 2);
  assert.equal(f.state.boards.length, 1);
  assert.equal(f.state.agents[0].displayName, 'Build bot');
  assert.equal(f.state.agents[0].members.create.projectId, f.state.boards[0].id);
  const delivered = await poll(f, id);
  assert.equal(delivered.data.boardId, f.state.boards[0].id);
});

test('a wrong claimant or verifier never learns whether the request is pending', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  assert.deepEqual((await poll(f, id, { verifier: 'x'.repeat(43) })).data, { error: 'invalid_grant' });
  assert.deepEqual((await poll(f, id, { claimant: 'x'.repeat(43) })).data, { error: 'invalid_grant' });
  await f.request('request-approve', { id, projectId: 501 });
  const stolen = await poll(f, id, { verifier: 'x'.repeat(43) });
  assert.equal(stolen.status, 400);
  assert.equal(stolen.data.token, undefined);
  assert.equal(f.state.flows[0].state, 'APPROVED');
});

test('a board the owner cannot use is refused and leaves the request open', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  const refused = await f.request('request-approve', { id, projectId: 999 });
  assert.equal(refused.status, 403);
  assert.equal(f.state.flows[0].state, 'CLAIMED');
  assert.equal(f.state.flows[0].ownerId, null);
  assert.equal(f.state.agents.length, 0);
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
});

test('once one person approves, nobody else can read, approve or decline the request', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  assert.equal(f.state.agents.length, 1);
  f.state.owner = 7;
  assert.equal((await f.request('request-status', { id })).status, 400);
  assert.equal((await f.request('request-approve', { id })).status, 400);
  assert.equal((await f.request('request-deny', { id })).status, 400);
  assert.equal(f.state.flows[0].ownerId, 42);
  assert.equal(f.state.agents.length, 1);
});

test('the approval screen and token delivery need the headless login flag, the link request does not', async () => {
  const f = headless();
  f.state.flagsOff.add(HEADLESS_FLAG);
  const { id } = (await requestLogin(f)).data;
  assert.equal((await f.request('request-status', { id })).status, 403);
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 403);
  assert.equal(f.state.agents.length, 0);
  f.state.flagsOff.delete(HEADLESS_FLAG);
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  f.state.flagsOff.add(HEADLESS_FLAG);
  const blocked = await poll(f, id);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.token, undefined);
  assert.equal(f.state.flows[0].state, 'APPROVED');
});

test('the old code sign-in flag does not open the headless approval screen', async () => {
  const f = headless();
  f.state.flagsOff.add('htpr-7552-agent-code-signin');
  const { id } = (await requestLogin(f)).data;
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 200);
  assert.equal((await poll(f, id)).status, 200);
});

test('declining stops the agent from ever getting a token', async () => {
  for (const approveFirst of [false, true]) {
    const f = headless();
    const { id } = (await requestLogin(f)).data;
    if (approveFirst) await f.request('request-approve', { id, projectId: 501 });
    const declined = await f.request('request-deny', { id });
    assert.equal(declined.status, 200);
    assert.deepEqual(declined.data, { state: 'DENIED' });
    assert.equal(f.state.flows[0].credential, null);
    const refused = await poll(f, id);
    assert.equal(refused.status, 403);
    assert.equal(refused.data.token, undefined);
    assert.equal((await f.request('request-approve', { id, projectId: 501 })).status, 403);
    if (approveFirst) {
      assert.equal(f.state.agents[0].mcpTokenJti, null);
      assert.ok(f.state.agents[0].revokedAt instanceof Date);
    } else {
      assert.equal(f.state.agents.length, 0);
    }
  }
});

test('browser actions refuse other sites, bearer tokens and agent sessions', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  const input = { id, projectId: 501 };
  assert.equal((await f.request('request-approve', input, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.request('request-approve', input, CLI)).status, 403);
  assert.equal((await f.request('request-approve', input, { authorization: 'Bearer fake' })).status, 403);
  f.state.actor = { userId: 42, agentId: 'other-agent', source: 'legacy' };
  assert.equal((await f.request('request-approve', input)).status, 403);
  f.state.actor = { userId: 42, source: 'cli-bearer' };
  assert.equal((await f.request('request-status', { id })).status, 403);
  assert.equal(f.state.agents.length, 0);
  assert.equal(f.state.flows[0].state, 'CLAIMED');
});

test('code sign-in requests and link requests cannot be approved through each other', async () => {
  const f = headless();
  const browserFlow = await f.start();
  await f.claim(browserFlow);
  assert.equal((await f.request('request-approve', { id: browserFlow.id, projectId: 501 })).status, 400);
  assert.equal((await f.request('request-status', { id: browserFlow.id })).status, 400);
  const { id } = (await requestLogin(f)).data;
  assert.equal((await f.request('approve', { id }, browserFlow)).status, 400);
  assert.equal(f.state.agents.length, 0);
});

test('an expired link cannot be approved or deliver a token', async () => {
  const f = headless();
  const { id } = (await requestLogin(f)).data;
  f.state.flows[0].expiresAt = new Date(Date.now() - 1);
  assert.equal((await f.request('request-status', { id })).data.state, 'EXPIRED');
  assert.equal((await f.request('request-approve', { id, projectId: 501 })).data.error, 'expired_token');
  assert.equal((await poll(f, id)).data.error, 'expired_token');
  assert.equal(f.state.agents.length, 0);
});

test('link requests reject unknown fields, bad names, bad secrets and rate limits', async () => {
  const f = headless();
  const base = { claimant: CLAIMANT, challenge: CHALLENGE, clientName: 'Build bot' };
  assert.equal((await f.request('request', { ...base, ownerId: 42 }, CLI)).status, 400);
  assert.equal((await f.request('request', { ...base, clientName: 'bad\u0007name' }, CLI)).status, 400);
  assert.equal((await f.request('request', { ...base, clientName: 'x'.repeat(61) }, CLI)).status, 400);
  assert.equal((await f.request('request', { ...base, challenge: 'short' }, CLI)).status, 400);
  const { id } = (await requestLogin(f)).data;
  assert.equal((await f.request('request-approve', { id, projectId: 'ops' })).status, 400);
  assert.equal((await f.request('request-approve', { id, agentName: '' })).status, 400);
  assert.equal(f.state.flows.length, 1);
  f.state.rate = 11;
  assert.equal((await f.request('request', base, CLI)).status, 429);
  assert.equal(f.state.flows.length, 1);
});
