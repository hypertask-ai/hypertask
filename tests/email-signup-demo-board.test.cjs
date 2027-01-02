const { withStubs } = require('./helpers/stub-map.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { NextRequest } = require('next/server')
const { load } = require('./task-route-loader.cjs')
const { loadModule } = require('./helpers/loadModule.cjs')

const root = path.resolve(__dirname, '..')
const guestId = 900
const userId = 100
const demoBoardId = 42
const connectTaskTitle = 'Connect your AI to Hypertask'

function loadTs(relativePath, aliases) {
  aliases = withStubs({
    '@/lib/identity': require("./task-route-loader.cjs").load("src/lib/identity.ts", {}),
    '@/lib/planLimits': { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false },
    '@/lib/mcp/boards/createBoardFromManifest': {},
    '@/lib/auth/signupAttributionContext': { createSignupContext: async () => null, consumeSignupContext: async () => null, consumeSignupCookie: async () => null, consumeGoogleSignupContext: async () => null, bindSignupCodeContext: async () => {}, takeSignupCodeContext: async () => null },
  }, aliases)

  return loadModule(relativePath, aliases, { cache: new Map() })
}

function loadFlags(relativePath) {
  return require('./helpers/flag-files.cjs').load(relativePath)
}

function makeHarness({ guestBoard = true, existing = false, memberships = 0, flagMode = 'EVERYONE', skipOnboarding = true, failProvision = false, failAdoption = false } = {}) {
  const calls = { provision: [], flags: [], mutations: [], emails: [], userLookups: [] }
  const user = {
    id: userId, accountId: 'account-new', uid: 'email-test', email: 'new@example.test', displayName: 'New',
    UserSetting: { id: 101, isVerified: true, onboardingTourStatus: true, onboardingTutorialStatus: true },
  }
  const guest = { id: guestId, uid: 'guest_test' }
  const teams = guestBoard ? [{ id: 'team-demo', title: 'Demo team', googleAccountId: 'account-guest' }] : []
  const projects = guestBoard ? [{ id: demoBoardId, title: 'Demo board', ownerId: guestId, status: 'Normal', teamId: 'team-demo', googleAccountId: 'account-guest' }] : []
  const tasks = guestBoard ? [{ id: 500, projectId: demoBoardId, title: 'My demo work' }, { id: 501, projectId: demoBoardId, title: connectTaskTitle }] : []
  if (existing) projects.push({ id: 99, title: 'Existing board', ownerId: userId, status: 'Normal', teamId: 'team-existing' })
  const prisma = {
    user: {
      findFirst: async () => existing ? user : null,
      findUnique: async ({ where }) => {
        calls.userLookups.push(where.id)
        return where.id === guestId ? guest : user
      },
      update: async ({ where, data }) => {
        if (where.id === guestId) Object.assign(guest, data)
        return user
      },
    },
    userSetting: { update: async () => user.UserSetting },
    googleAccount: { findFirst: async () => ({ id: user.accountId, stripe_customer_id: 'customer-test' }) },
    team: {
      findFirst: async ({ where }) => {
        const ownerAccountId = where.googleAccount.userId === guestId ? 'account-guest' : user.accountId
        return teams.find((team) => team.googleAccountId === ownerAccountId) ?? null
      },
      create: async ({ data }) => {
        const team = { id: `team-${teams.length}`, ...data }
        teams.push(team)
        return team
      },
      updateMany: async ({ data }) => {
        calls.mutations.push('adopt-team')
        teams.forEach((team) => Object.assign(team, data))
      },
    },
    team_Activity: { create: async () => {} },
    user_Activity: { update: async () => {} },
    project: {
      count: async ({ where }) => projects.filter((project) => project.ownerId === where.ownerId && project.status === where.status).length,
      findMany: async ({ where }) => projects.filter((project) => project.ownerId === where.ownerId && project.status === where.status),
      findFirst: async ({ where }) => {
        const project = projects.find((project) => project.ownerId === where.ownerId && project.status === where.status)
        return project ? { ...project, team: teams.find((team) => team.id === project.teamId) } : null
      },
      updateMany: async ({ where, data }) => {
        calls.mutations.push('adopt-board')
        projects.filter((project) => where.id.in.includes(project.id)).forEach((project) => Object.assign(project, data))
      },
    },
    member: { count: async () => memberships, findFirst: async () => memberships > 0 ? { id: 1 } : null, deleteMany: async () => {}, updateMany: async () => {} },
    member_Team: { updateMany: async () => {} },
    assignees: { updateMany: async () => {} },
    section: { create: async ({ data }) => ({ id: 201, ...data }) },
    $transaction: async (callback) => {
      if (failAdoption) throw new Error('test adoption failure')
      return callback(prisma)
    },
    featureFlag: { findUnique: async ({ where }) => {
      calls.flags.push(where.key)
      return flagMode === null ? null : { mode: flagMode }
    } },
  }
  const aliases = {
    '@/lib/prisma': prisma,
    '@/lib/auth/getSessionUser': {},
    '@/lib/agentRuns/model': {},
    '@/lib/flags/keys': loadFlags('src/lib/flags/keys.ts'),
    '@/lib/auth/session': {
      SESSION_COOKIE: 'ht_session', SESSION_TTL_SECONDS: 3600,
      verifySession: (token) => token === 'guest-session' ? { id: guestId } : null,
      signSession: () => 'new-session', sessionCookieOptions: () => ({}), clearBetterAuthSessionCookies: () => {},
    },
    '@/lib/auth/sessionRevocation': { isSessionTokenRevoked: async () => false, revokeSessionToken: async () => {}, revokeOtherUserSessions: async () => true },
    '@/lib/demo/guest': { GUEST_UID_PREFIX: 'guest_' },
    '@/lib/configs/auth.config': { onboarding: { skipOnboarding, shouldSkipInteractive: true } },
    '@/lib/constants/constants': { companySizeOptions: ['Just me'], companyRoleOptions: ['Founder'] },
    '@/utils/controllers/users/update_or_create_user': async () => ({ status: 200, res: { user, isNewUser: !existing } }),
    '@/utils/controllers/users/findUserByEmail': { findUserByEmail: (email) => prisma.user.findFirst({ where: { email } }) },
    '@/utils/controllers/users/autoJoinByEmailDomain': async () => {},
    '@/lib/auth/requestBaseUrl': { getRequestBaseUrl: () => 'https://app.hypertask.ai' },
    '@/lib/auth/slimUserCookie': { slimUserForCookie: (value) => value },
    '@/lib/auth/themeCookie': { seedResponseThemeCookie: () => {} },
    '@/lib/telemetry/signupAnalytics': { signupAttributionFromHeaders: () => ({}) },
    '@/lib/telemetry/activationOccurrences': { captureActivationOccurrence: async () => null },
    '@/lib/telemetry/savedWork': { enqueueBoardCreated: async () => "board-key", processAnalyticsIntentSoon: () => {}, enqueueTaskCreated: async () => "task-key", creationChannelFromHeader: () => 'web', CREATION_CHANNEL_HEADER: 'X-Hypertask-Creation-Channel', CREATION_AGENT_HEADER: 'X-Hypertask-Creation-Agent' },
    '@/lib/auth/emailLinkToken': { consumeEmailLinkToken: async () => true },
    '@/lib/auth/emailCodeRateLimit': {
      getEmailCodeClientIp: () => '192.0.2.1', claimEmailCodeAttempt: async () => ({ ipAllowed: true, emailAllowed: true }),
    },
    '@/lib/services/verificationCodeService': { VerificationCodeService: {
      verifyCode: async () => user.email, isRateLimited: () => ({ limited: false }),
    } },
    jsonwebtoken: { verify: () => ({ sub: user.email }), sign: () => 'test-verification-token' },
    '@/lib/email/sendEmail': { sendEmail: async (args) => { calls.emails.push(args) } },
    '@/utils/helperFunctions/helperFunctions': { getSequentialLetters: () => 'MB' },
    '@/utils/controllers/logs/createLog': () => {},
    '@/lib/subscription': { stripe: { customers: { retrieve: async () => ({ id: 'customer-test' }) } } },
    '../projects/create': { createProjectViewAndCreateDefault: async () => {} },
    '@/lib/configs/general.config': { generalConfig: { hyperAiId: 1 } },
    '../projects/createProjectWithStableName': { createProvisionedProjectWithStableName: async (data) => {
      const project = { id: 200, status: 'Normal', ...data }
      projects.push(project)
      return project
    } },
    '../tasks/createTaskCore': { createProvisionedTaskCore: async (data) => {
      const task = { id: 600 + tasks.length, ...data }
      tasks.push(task)
      return { task }
    } },
    '../assignees/assign': async () => {},
    '@/lib/stripeCustomerName': { stripeCustomerName: () => 'New' },
    '@vercel/functions': { waitUntil: () => {} },
    '@/lib/onboarding/emails/welcome': { maybeSendWelcomeEmail: async () => 'flag_off' },
    '@/lib/onboarding/emails/agentNudge': { maybeScheduleAgentNudge: async () => 'flag_off' },
    '@/lib/flags/definitions/htpr-7294-daily-funnel-probe': { HTPR_7294_DAILY_FUNNEL_PROBE_FLAG: 'htpr-7294-daily-funnel-probe' },
    '@/lib/funnelProbe/inbox': { isProbeRecipientEmail: () => false, storeProbeVerificationLink: async () => {} },
    '@/lib/funnelProbe/signupGuard': { gateProbeInstantSignup: async () => ({ ok: true }) },
  }
  aliases['@/lib/flags/definitions'] = loadFlags('src/lib/flags/definitions.ts')
  aliases['@/lib/flags'] = loadTs('src/lib/flags.ts', aliases)
  aliases['@/lib/onboarding/installCommands'] = loadTs('src/lib/onboarding/installCommands.ts', {})
  const onboarding = loadTs('src/utils/controllers/users/completeOnboardingStep.ts', aliases)
  aliases['@/utils/controllers/users/completeOnboardingStep'] = {
    CompleteOnboardingFirstStepProvisioning: async (...args) => {
      calls.provision.push(args)
      if (failProvision) throw new Error('test provisioning failure')
      return onboarding.CompleteOnboardingFirstStepProvisioning(...args)
    },
  }
  aliases['@/utils/controllers/demo/adoptGuestBoards'] = loadTs('src/utils/controllers/demo/adoptGuestBoards.ts', aliases)
  aliases['@/utils/controllers/demo/resolveLoginBoard'] = loadTs('src/utils/controllers/demo/resolveLoginBoard.ts', aliases)
  const helperPath = 'src/utils/controllers/users/provisionFirstWorkspace.ts'
  if (fs.existsSync(path.join(root, helperPath))) {
    aliases['@/utils/controllers/users/provisionFirstWorkspace'] = loadTs(helperPath, aliases)
  }
  return { calls, user, guest, teams, projects, tasks, aliases }
}

async function runRoute(routeName, options = {}) {
  const harness = makeHarness(options)
  const original = { log: console.log, error: console.error, fetch: global.fetch, jwt: process.env.JWT_SECRET, resend: process.env.RESEND_API_KEY }
  console.log = () => {}
  console.error = () => {}
  process.env.JWT_SECRET = 'test-only-not-a-real-credential'
  process.env.RESEND_API_KEY = 'test-only-not-a-real-credential'
  global.fetch = async () => new Response(JSON.stringify(harness.projects.filter((project) => project.ownerId === userId)))
  try {
    const { POST } = loadTs(`src/app/api/auth/${routeName}/route.ts`, harness.aliases)
    const response = await POST(new NextRequest(`https://app.hypertask.ai/api/auth/${routeName}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(options.guestBoard === false ? {} : { Cookie: 'ht_session=guest-session' }) },
      body: JSON.stringify({ email: harness.user.email, code: '123456', token: 'test-email-token' }),
    }))
    assert.equal(response.status, 200)
    if (routeName === 'instant-signup') {
      assert.equal(response.cookies.get('ht_session'), undefined)
      assert.equal(harness.calls.emails.length, 1)
    } else {
      assert.equal(response.cookies.get('ht_session')?.value, 'new-session')
    }
    return { ...harness, body: await response.json(), response }
  } finally {
    console.log = original.log
    console.error = original.error
    global.fetch = original.fetch
    if (original.jwt === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = original.jwt
    if (original.resend === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = original.resend
  }
}

for (const route of ['verify-email-token', 'verify-code', 'instant-signup']) {
  test(`${route}: adopts the demo workspace before onboarding without duplicate boards or starter tasks`, async () => {
    const result = await runRoute(route)
    assert.equal(result.projects.find((project) => project.id === demoBoardId).ownerId, userId)
    assert.equal(result.guest.uid, 'exguest_test')
    assert.equal(result.projects.length, 1)
    assert.equal(result.teams.length, 1)
    assert.equal(result.tasks.length, 2)
    assert.equal(result.tasks.filter((task) => task.title === connectTaskTitle).length, 1)
    assert.equal(result.calls.provision.length, 0)
    if (route.startsWith('verify-')) {
      assert.equal(result.body.prevBoard.id, demoBoardId)
      assert.equal(result.response.cookies.get('previousBoard')?.value, `project-${demoBoardId}|&|`)
    }
  })

  test(`${route}: without a guest board preserves the existing first-workspace contract`, async () => {
    const result = await runRoute(route, { guestBoard: false })
    assert.equal(result.calls.provision.length, 1)
    assert.equal(result.teams.length, 1)
    assert.equal(result.teams[0].title, 'MyTeam')
    assert.equal(result.projects.length, 1)
    assert.equal(result.tasks.filter((task) => task.title === connectTaskTitle).length, 1)
    assert.equal(result.projects[0].title, 'MyBoard')
  })

  test(`${route}: existing board owners never receive the guest workspace`, async () => {
    const result = await runRoute(route, { existing: true })
    assert.equal(result.projects.find((project) => project.id === demoBoardId).ownerId, guestId)
    assert.equal(result.guest.uid, 'guest_test')
    assert.deepEqual(result.calls.mutations, [])
    assert.equal(result.calls.provision.length, 0)
  })
}

for (const route of ['verify-email-token', 'verify-code', 'instant-signup']) {
  test(`${route}: membership-only accounts still refuse adoption`, async () => {
    const result = await runRoute(route, { memberships: 1 })
    assert.equal(result.projects.find((project) => project.id === demoBoardId).ownerId, guestId)
    assert.deepEqual(result.calls.mutations, [])
  })

  test(`${route}: failed adoption still provisions the ordinary starter board`, async () => {
    const result = await runRoute(route, { failAdoption: true })
    assert.equal(result.projects.find((project) => project.id === demoBoardId).ownerId, guestId)
    assert.equal(result.calls.provision.length, 1)
    assert.equal(result.projects.find((project) => project.title === 'MyBoard').ownerId, userId)
  })
}

for (const route of ['verify-email-token', 'verify-code']) {
  test(`${route}: users not auto-provisioned still adopt their demo workspace`, async () => {
    const result = await runRoute(route, { skipOnboarding: false })
    assert.equal(result.projects[0].ownerId, userId)
    assert.equal(result.calls.provision.length, 0)
  })
}

const onboardingBody = { teamTitle: 'Acme', companySize: 'Just me', companyRole: 'Founder' }
const onboardingSessions = new Map([['ht_session=user-session', userId], ['ht_session=guest-session', guestId]])

function setupOnboardingStep1(t, options) {
  t.mock.method(console, 'log', () => {})
  const harness = makeHarness(options)
  const { POST } = loadTs('src/app/api/users/completeOnboardingStep1/route.ts', {
    ...harness.aliases,
    '@/lib/auth/getSessionUser': {
      getSessionUser: async (headers) => {
        const sessionUserId = onboardingSessions.get(headers.get('cookie'))
        return sessionUserId === undefined ? null : { userId: sessionUserId, teamScope: null, source: 'legacy', needsBridge: true }
      },
    },
  })
  const post = async (body, session) => {
    const response = await POST(new NextRequest('https://app.hypertask.ai/api/users/completeOnboardingStep1', {
      method: 'POST',
      headers: session ? { Cookie: `ht_session=${session}` } : {},
      body: JSON.stringify(body),
    }))
    return { statusCode: response.status, body: await response.json() }
  }
  return { ...harness, post }
}

test('completeOnboardingStep1: refuses a caller without a session even when the body names a user', async (t) => {
  const { post, calls, teams } = setupOnboardingStep1(t, { guestBoard: false })
  const response = await post({ ...onboardingBody, userId })
  assert.equal(response.statusCode, 401)
  assert.deepEqual(calls.userLookups, [])
  assert.equal(calls.provision.length, 0)
  assert.equal(teams.length, 0)
})

test('completeOnboardingStep1: provisions the session user and ignores a spoofed body userId', async (t) => {
  const { post, calls, teams, projects } = setupOnboardingStep1(t, { guestBoard: false })
  const response = await post({ ...onboardingBody, userId: guestId }, 'user-session')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(calls.userLookups, [userId])
  assert.deepEqual(calls.provision.map(([owner]) => owner.id), [userId])
  assert.deepEqual(teams.map(({ title, googleAccountId }) => ({ title, googleAccountId })), [{ title: 'Acme', googleAccountId: 'account-new' }])
  assert.equal(projects.length, 0)
  assert.equal(response.body.response.Team.title, 'Acme')
  assert.equal(response.body.response.Project, null)
})

test('completeOnboardingStep1: a guest session cannot move its boards into the account named in the body', async (t) => {
  const { post, calls, guest, projects } = setupOnboardingStep1(t)
  const response = await post({ ...onboardingBody, userId }, 'guest-session')
  assert.equal(response.statusCode, 200)
  assert.equal(response.body.response.Team.id, 'team-demo')
  assert.equal(projects.find((project) => project.id === demoBoardId).ownerId, guestId)
  assert.equal(guest.uid, 'guest_test')
  assert.deepEqual(calls.mutations, [])
  assert.deepEqual(calls.userLookups, [guestId])
  assert.equal(calls.provision.length, 0)
})

test('completeOnboardingStep1: repeating the step returns the team already owned', async (t) => {
  const { post, calls, teams } = setupOnboardingStep1(t, { guestBoard: false })
  const first = await post(onboardingBody, 'user-session')
  const second = await post(onboardingBody, 'user-session')
  assert.equal(first.statusCode, 200)
  assert.equal(second.statusCode, 200)
  assert.equal(second.body.response.Team.id, first.body.response.Team.id)
  assert.equal(second.body.response.Project, null)
  assert.equal(calls.provision.length, 1)
  assert.equal(teams.length, 1)
})

for (const [label, body] of [
  ['a missing body', undefined],
  ['a blank team name', { ...onboardingBody, teamTitle: '   ' }],
  ['a non-text team name', { ...onboardingBody, teamTitle: { contains: 'a' } }],
  ['an unknown field', { ...onboardingBody, boardTitle: 'Other' }],
]) {
  test(`completeOnboardingStep1: rejects ${label}`, async (t) => {
    const { post, calls } = setupOnboardingStep1(t, { guestBoard: false })
    const response = await post(body, 'user-session')
    assert.equal(response.statusCode, 400)
    assert.equal(calls.provision.length, 0)
  })
}

test('funnel-probe-signup cron accepts deployment CRON_SECRET', async () => {
  const prev = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'cron-gate-secret'
  try {
    const route = load('src/app/api/cron/funnel-probe-signup/route.ts', {
      '@/lib/flags': { FEATURE_FLAG_OWNER_USER_ID: 6, isFeatureEnabled: async () => true },
    })
    const url = 'https://app.hypertask.ai/api/cron/funnel-probe-signup'
    assert.equal((await route.GET(new NextRequest(url))).status, 401)
    const ok = await route.GET(new NextRequest(url, { headers: { authorization: 'Bearer cron-gate-secret' } }))
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.equal(body.ok, true)
    assert.equal(body.runner, 'github-actions')
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = prev
  }
})

test('funnel-probe-inbox accepts deployment CRON_SECRET', async () => {
  const prev = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'inbox-route-secret'
  const email = 'daily-x@funnel-probe.hypertask.app'
  try {
    const route = load('src/app/api/ops/funnel-probe-inbox/route.ts', {
      '@/lib/flags': { FEATURE_FLAG_OWNER_USER_ID: 6, isFeatureEnabled: async () => true },
      '@/lib/funnelProbe/inbox': {
        isProbeRecipientEmail: (to) => to === email,
        readProbeInbox: async (to) => (to === email ? { runId: 'x' } : null),
      },
    })
    const url = `https://app.hypertask.ai/api/ops/funnel-probe-inbox?email=${encodeURIComponent(email)}`
    assert.equal((await route.GET(new NextRequest(url))).status, 401)
    const ok = await route.GET(new NextRequest(url, { headers: { authorization: 'Bearer inbox-route-secret' } }))
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).found, true)
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = prev
  }
})
