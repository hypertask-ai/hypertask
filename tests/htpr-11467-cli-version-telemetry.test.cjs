const assert = require('node:assert/strict')
const test = require('node:test')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { latestCliRelease } = require('../config/parity/contract.json')

const { identifyMcpCli, cliRuntimeFor, cliUpgradeNotice, isCliOutdated } = loadModule('src/lib/mcp/cliVersion.ts')

test('CLI identity comes from an exact user agent, then a valid version header', () => {
  for (const [userAgent, header, client, version, runtime] of [
    ['hypertask/0.2.86', null, 'hypertask', '0.2.86', 'rust'],
    ['hypertask-cli/2.0.10', '0.2.1', 'hypertask-cli', '2.0.10', 'node'],
    ['htz/0.2.15', null, 'htz', '0.2.15', 'zig'],
    ['reqwest/0.12', '0.2.80-beta.1', 'hypertask', '0.2.80-beta.1', 'rust'],
  ]) {
    assert.deepEqual(identifyMcpCli(userAgent, header), { client, version })
    assert.equal(cliRuntimeFor(client), runtime)
  }
  for (const [userAgent, header] of [[null], [''], ['hypertask/latest'], ['htz/0.2.0 injected'], [null, 'latest'], [null, '0.2.80 injected']]) {
    assert.equal(identifyMcpCli(userAgent, header), null)
  }
})

test('only old Rust releases and every legacy client get an upgrade notice', () => {
  for (const [client, version, outdated] of [
    ['hypertask', '0.2.9', true], ['hypertask', '0.1.99', true], ['hypertask', '0.2.86', false],
    ['hypertask', '0.2.100', false], ['hypertask', '1.0.0', false], ['hypertask', 'unknown', false],
    ['hypertask-cli', '2.0.10', true], ['htz', '0.2.15', true],
  ]) {
    assert.equal(isCliOutdated({ client, version }, '0.2.86'), outdated, `${client}/${version}`)
    const notice = cliUpgradeNotice({ client, version }, '0.2.86')
    if (outdated) assert.match(notice, /^(?=.*0\.2\.86)(?=.*curl -fsSL https:\/\/hypertask\.ai\/install \| sh)[\x20-\x7e]+$/)
    else assert.equal(notice, null)
  }
})

test('PostHog sees each token and version once an hour, without the token or request failures', async (t) => {
  let now = 1_000_000
  let client
  const captures = []
  const scheduled = []
  t.mock.method(Date, 'now', () => now)
  t.mock.method(console, 'warn', () => {})
  const { logMcpCliUsage } = loadModule('src/lib/mcp/clientTelemetry.ts', {
    './signupAnalytics': { postHogClient: () => client },
    '@vercel/functions': { waitUntil: (promise) => scheduled.push(promise) },
  })
  const use = (version, token = 'private-token') => logMcpCliUsage(
    new Request('https://app.hypertask.ai/api/mcp/tasks', { headers: { 'User-Agent': `hypertask/${version}` } }),
    token, { user: { id: 6 }, agentId: 'agent-123' }, () => {},
  )
  use('0.0.1')
  assert.equal(scheduled.length, 0)
  client = { captureImmediate: async (capture) => { captures.push(capture); throw new Error('unavailable') } }
  use('0.0.1')
  use('0.0.1')
  assert.equal(captures.length, 1)
  const { distinctId, event, properties: { environment, ...properties } } = captures[0]
  assert.deepEqual({ distinctId, event, ...properties }, {
    distinctId: '6', event: 'mcp_cli_version_seen', cli_client: 'hypertask', cli_runtime: 'rust', cli_version: '0.0.1',
    cli_latest_version: latestCliRelease.version, cli_outdated: true, user_id: 6, agent_id: 'agent-123', $process_person_profile: false,
  })
  use('0.0.2')
  assert.equal(captures.length, 2)
  now += 60 * 60 * 1000
  use('0.0.1')
  assert.equal(captures.length, 3)
  await Promise.all(scheduled)
  assert.doesNotMatch(JSON.stringify(captures), /private-token/)
})

test('agent API responses carry the notice only for outdated CLIs', async () => {
  const { default: proxy } = loadModule('src/proxy.ts', {
    './utils/edgeHelpers': { isValidUser: () => ({ isValid: false, user: null }) },
    './utils/serverActions': {}, './utils/helperFunctions/helperFunctions': {},
    '@/lib/auth/sessionEdge': {}, '@/lib/auth/cookieIdentity': {},
    '@/lib/auth/sessionRevocation': {}, '@/lib/telemetry/signupAnalytics': {},
  })
  for (const route of ['/api/mcp/projects', '/api/v1/tasks']) {
    for (const [userAgent, expected] of [
      ['hypertask/0.0.1', /^Update Hypertask CLI/], ['hypertask-cli/2.0.10', /^Legacy Hypertask CLI/], [`hypertask/${latestCliRelease.version}`, /^$/],
    ]) {
      const request = new NextRequest(`https://app.hypertask.ai${route}`, { headers: { Authorization: 'Bearer fixture', 'User-Agent': userAgent } })
      assert.match((await proxy(request)).headers.get('x-cli-upgrade-notice') ?? '', expected)
    }
  }
})

test('guest boards always show the Rust installer', () => {
  const { CLI_INSTALL_COMMAND } = loadModule('src/lib/onboarding/installCommands.ts')
  const { GUEST_SEED_TASKS_IN_PROGRESS, getGuestSeedTasksInProgress } = loadModule('src/lib/demo/guestSeedTasks.ts')
  for (const [{ description }] of [GUEST_SEED_TASKS_IN_PROGRESS, getGuestSeedTasksInProgress(), getGuestSeedTasksInProgress(false)]) {
    assert.ok(description.includes(CLI_INSTALL_COMMAND))
    assert.doesNotMatch(description, /npm install/)
  }
})
