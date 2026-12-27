const test = require('node:test')
const assert = require('node:assert/strict')
const { stubFlags } = require('./helpers/flags.cjs')
const { load } = require('./task-route-loader.cjs')

const END_UNPROVEN_SESSIONS = 'htpr-11119-end-unproven-sessions'

process.env.SESSION_SECRET = 'htpr-8979-fixture-secret'
process.env.JWT_SECRET = 'htpr-8979-fixture-secret'

const STRAIGHT_BOARD_UNVERIFIED = {
  uid: 'email_sb_2f8f0f7c-2a7a-4c3f-9c1c-9d5d2a1b7c40',
  emailVerified: false,
  UserSetting: { isVerified: false },
}
const STRAIGHT_BOARD_VERIFIED = {
  uid: 'email_sb_2f8f0f7c-2a7a-4c3f-9c1c-9d5d2a1b7c40',
  emailVerified: true,
  UserSetting: { isVerified: true },
}
const KNOWN_EMAIL_UNVERIFIED = {
  uid: 'email_2f8f0f7c-2a7a-4c3f-9c1c-9d5d2a1b7c40',
  emailVerified: false,
  UserSetting: { isVerified: false },
}

function prismaWithUser(user) {
  return { user: { findUnique: async () => user } }
}

function notificationFixture(user) {
  const sent = []
  const guard = load('src/lib/auth/unverifiedEmailAccount.ts', {
    '@/lib/prisma': prismaWithUser(user),
  })
  const modules = load('src/utils/controllers/notifications/sendNotification.ts', {
    '@/lib/auth/unverifiedEmailAccount': guard,
    '@/lib/prisma': prismaWithUser(user),
    '@/lib/flags': {
      isFeatureEnabled: async () => false,
    },
    '@/lib/access/canReadTaskNow': { canReadTaskNow: async () => true },
    './emailTemplates': {
      renderNotificationEmail: () => ({ subject: 'Task moved', html: '<p>moved</p>' }),
    },
    './digest': { enqueueDigest: async () => false },
    '@/lib/email/sendEmail': { sendEmail: async (payload) => { sent.push(payload) } },
    '@/lib/email/unsubscribe': { unsubscribeHeaders: () => ({}) },
    './projectMute': { isTaskProjectMuted: async () => false },
    '@/lib/email/inboundReply': { createNotificationReplyAddress: () => 'reply@hypertask.ai' },
  })
  const shouldNotify = load('src/utils/controllers/notifications/shouldNotify.ts', {
    '@/lib/auth/unverifiedEmailAccount': guard,
    '@/lib/prisma': {
      user: { findUnique: async () => user },
      userSetting: {
        findUnique: async () => ({
          notification: true,
          notificationMatrix: null,
          notificationPreference: 'all',
        }),
      },
    },
  })
  return { ...modules, ...shouldNotify, sent }
}

const mentionBody = (userId) => ({
  sender: 'Runner',
  recipient: 'signup@example.com',
  recipientName: 'signup',
  title: 'A task',
  link: 'https://app.hypertask.ai/detail/project-15/1',
  commentText: 'look here',
  userId,
  taskId: undefined,
})

test('unverified straight-board signup receives no mention email', async () => {
  const fixture = notificationFixture(STRAIGHT_BOARD_UNVERIFIED)

  const handled = await fixture.sendEmailNotification('Mention', mentionBody(6))

  assert.equal(handled, true)
  assert.deepEqual(fixture.sent, [])
})

test('unverified straight-board signup is refused every email and push notification', async () => {
  const fixture = notificationFixture(STRAIGHT_BOARD_UNVERIFIED)

  assert.equal(await fixture.shouldNotify(6, 'Mentioned', 'email'), false)
  assert.equal(await fixture.shouldNotify(6, 'Assigned', 'email'), false)
  assert.equal(await fixture.shouldNotify(6, 'TaskMoved', 'push'), false)
})

test('verified straight-board signup keeps mention email and push', async () => {
  const fixture = notificationFixture(STRAIGHT_BOARD_VERIFIED)

  const handled = await fixture.sendEmailNotification('Mention', mentionBody(6))

  assert.equal(handled, true)
  assert.equal(fixture.sent.length, 1)
  assert.equal(fixture.sent[0].to, 'signup@example.com')
  assert.equal(await fixture.shouldNotify(6, 'Mentioned', 'email'), true)
})

test('a normal account that has not verified its address still gets account mail', async () => {
  const fixture = notificationFixture(KNOWN_EMAIL_UNVERIFIED)

  assert.equal(await fixture.shouldNotify(6, 'Mentioned', 'email'), true)
})

function memoryRedis() {
  const values = new Map()
  return {
    values,
    async set(key, value) {
      values.set(key, value)
      return 'OK'
    },
    async get(key) {
      return values.get(key) ?? null
    },
    async mget(...keys) {
      return keys.map((key) => values.get(key) ?? null)
    },
  }
}

function sessionStore(rows) {
  return {
    rows,
    betterAuthSession: {
      async deleteMany({ where }) {
        const kept = rows.filter((row) => row.userId !== where.userId || row.token === where.token?.not)
        const count = rows.length - kept.length
        rows.splice(0, rows.length, ...kept)
        return { count }
      },
    },
  }
}

const sessionRows = () => [
  { userId: 6, token: 'earlier' },
  { userId: 6, token: 'current' },
  { userId: 7, token: 'teammate' },
]

function revocationWith(redis, prisma, enabled = true) {
  return load('src/lib/auth/sessionRevocation.ts', {
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/flags': stubFlags({ [END_UNPROVEN_SESSIONS]: enabled }),
    '@/lib/prisma': prisma,
    react: require('react'),
  })
}

async function atOffset(offsetSeconds, run) {
  const realNow = Date.now
  const realClock = realNow()
  Date.now = () => realClock + offsetSeconds * 1000
  try {
    return await run()
  } finally {
    Date.now = realNow
  }
}

test('confirming the address ends the earlier sign-in and keeps a later one', async () => {
  const redis = memoryRedis()
  const session = load('src/lib/auth/session.ts')
  const revocation = load('src/lib/auth/sessionRevocation.ts', {
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/flags': stubFlags({ [END_UNPROVEN_SESSIONS]: true }),
    '@/lib/prisma': sessionStore([]),
    react: require('react'),
  })

  const earlierSignIn = await atOffset(-600, async () => session.signSession({ id: 6, email: 'signup@example.com' }))

  assert.equal(await revocation.isSessionTokenRevoked(earlierSignIn, { failClosed: true }), false)
  assert.equal(await revocation.endAllSessionsForUser(6), true)
  assert.equal(await revocation.isSessionTokenRevoked(earlierSignIn, { failClosed: true }), true)

  const laterSignIn = await atOffset(120, async () => session.signSession({ id: 6, email: 'signup@example.com' }))
  assert.equal(await revocation.isSessionTokenRevoked(laterSignIn, { failClosed: true }), false)
})

test('another account keeps its sign-in when one account confirms', async () => {
  const redis = memoryRedis()
  const session = load('src/lib/auth/session.ts')
  const revocation = load('src/lib/auth/sessionRevocation.ts', {
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/flags': stubFlags({ [END_UNPROVEN_SESSIONS]: true }),
    '@/lib/prisma': sessionStore([]),
    react: require('react'),
  })

  const otherAccount = await atOffset(-600, async () => session.signSession({ id: 7, email: 'teammate@example.com' }))
  assert.equal(await revocation.endAllSessionsForUser(6), true)

  assert.equal(await revocation.isSessionTokenRevoked(otherAccount, { failClosed: true }), false)
})

test('ending the earlier sessions reports failure when the store refuses', async () => {
  const revocation = load('src/lib/auth/sessionRevocation.ts', {
    '@/lib/redis': {
      getRedis: async () => ({
        async set() {
          throw new Error('redis unavailable')
        },
        async get() {
          throw new Error('redis unavailable')
        },
        async mget() {
          throw new Error('redis unavailable')
        },
      }),
    },
    '@/lib/flags': stubFlags({ [END_UNPROVEN_SESSIONS]: true }),
    '@/lib/prisma': sessionStore([]),
    react: require('react'),
  })

  assert.equal(await revocation.endAllSessionsForUser(6), false)
})

test('confirming the address deletes every earlier Better Auth session of that account only', async () => {
  const store = sessionStore(sessionRows())

  assert.equal(await revocationWith(memoryRedis(), store).endAllSessionsForUser(6), true)
  assert.deepEqual(store.rows, [{ userId: 7, token: 'teammate' }])
})

test('the sign-in that proved the address keeps its own Better Auth session', async () => {
  const store = sessionStore(sessionRows())

  assert.equal(await revocationWith(memoryRedis(), store).endAllSessionsForUser(6, { exceptBetterAuthToken: 'current' }), true)
  assert.deepEqual(store.rows, [{ userId: 6, token: 'current' }, { userId: 7, token: 'teammate' }])
})

test('with the flag off the cutoff is written and Better Auth sessions stay', async () => {
  const redis = memoryRedis()
  const store = sessionStore(sessionRows())

  assert.equal(await revocationWith(redis, store, false).endAllSessionsForUser(6), true)
  assert.equal(redis.values.has('ht_session:user-revoked-before:6'), true)
  assert.deepEqual(store.rows, sessionRows())
})

test('a Redis outage still deletes the Better Auth sessions and reports failure', async () => {
  const store = sessionStore(sessionRows())
  const brokenRedis = { async set() { throw new Error('redis unavailable') } }

  assert.equal(await revocationWith(brokenRedis, store).endAllSessionsForUser(6), false)
  assert.deepEqual(store.rows, [{ userId: 7, token: 'teammate' }])
})

test('a database outage still writes the cutoff and reports failure', async () => {
  const redis = memoryRedis()
  const brokenStore = { betterAuthSession: { async deleteMany() { throw new Error('database unavailable') } } }

  assert.equal(await revocationWith(redis, brokenStore).endAllSessionsForUser(6), false)
  assert.equal(redis.values.has('ht_session:user-revoked-before:6'), true)
})

function pluginFixture(user, enabled = true) {
  const minted = []
  const ended = []
  const session = load('src/lib/auth/session.ts')
  const prisma = {
    user: { findUnique: async () => user && { id: 6, email: 'signup@example.com', ...user } },
    project: { findFirst: async () => null },
  }
  const mocks = {
    '@/lib/flags': stubFlags({ [END_UNPROVEN_SESSIONS]: enabled }),
    '@/lib/prisma': prisma,
    '@/lib/auth/session': session,
    '@/lib/auth/sessionRevocation': {
      isSessionTokenRevoked: async () => false,
      revokeSessionToken: async () => {},
      endAllSessionsForUser: async (...args) => { ended.push({ args, mintedBefore: minted.length }); return true },
    },
    '@/lib/auth/unverifiedEmailAccount': load('src/lib/auth/unverifiedEmailAccount.ts', { '@/lib/prisma': prisma }),
    '@/lib/appShellBootstrap/server': { getAppShellBootstrap: async () => ({}) },
    '@/lib/auth/slimUserCookie': { slimUserForCookie: () => ({}) },
    '@/lib/auth/themeCookie': { getThemeCookieOptions: () => ({}) },
    '@/lib/themePreferences': { themeCookieSeedValue: () => undefined },
    '@/lib/configs/auth.config': { cookies: { theme: 'theme' } },
    '@/lib/constants/constants': {},
    '@/lib/onboarding/emails/welcome': { maybeSendWelcomeEmail: async () => {} },
    '@/lib/onboarding/emails/agentNudge': { maybeScheduleAgentNudge: async () => {} },
    '@/utils/controllers/demo/adoptGuestBoards': { adoptGuestBoards: async () => {} },
    '@/utils/controllers/demo/resolveLoginBoard': { resolveLoginBoard: async () => undefined },
    '@/utils/controllers/users/provisionFirstWorkspace': {},
    '@vercel/functions': { waitUntil: () => {} },
    'better-auth/api': {
      APIError: { fromStatus: (status, body) => Object.assign(new Error(body.message), { status, body }) },
      createAuthEndpoint: (_path, _options, handler) => handler,
      createAuthMiddleware: (handler) => handler,
      getSessionFromCtx: async () => null,
    },
    'better-auth/cookies': { setSessionCookie: async () => { minted.push('better-auth') } },
  }
  const ctx = {
    getCookie: (name) => name === session.SESSION_COOKIE ? session.signSession({ id: 6, email: 'signup@example.com' }) : undefined,
    setCookie: (name) => { minted.push(name) },
    setHeader: () => {},
    json: (body) => body,
    context: { internalAdapter: {
      findUserById: async () => ({ id: '6' }),
      createSession: async () => { minted.push('row'); return { token: 'fresh' } },
    } },
  }
  return { mocks, ctx, minted, ended }
}

function bridges(fixture) {
  const { bridgeSessionPlugin } = load('src/lib/auth/bridgePlugin.ts', fixture.mocks)
  const { legacyCookiePlugin } = load('src/lib/auth/legacyCookiePlugin.ts', {
    ...fixture.mocks,
    'better-auth/api': { ...fixture.mocks['better-auth/api'], getSessionFromCtx: async () => ({ user: { id: '6' } }) },
  })
  return {
    'bridge-session': bridgeSessionPlugin().endpoints.bridgeSession,
    'bridge-legacy-session': legacyCookiePlugin().endpoints.bridgeLegacySession,
  }
}

for (const bridge of ['bridge-session', 'bridge-legacy-session']) {
  test(`${bridge} refuses an unverified straight-board account and mints nothing`, async () => {
    const fixture = pluginFixture(STRAIGHT_BOARD_UNVERIFIED)

    await assert.rejects(bridges(fixture)[bridge](fixture.ctx), { status: 'FORBIDDEN', body: { message: 'Please confirm your email first', code: 'EMAIL_UNVERIFIED' } })
    assert.deepEqual(fixture.minted, [])
  })

  test(`${bridge} still works for a confirmed straight-board account and for a normal one`, async () => {
    for (const user of [STRAIGHT_BOARD_VERIFIED, KNOWN_EMAIL_UNVERIFIED]) {
      const fixture = pluginFixture(user)

      assert.equal((await bridges(fixture)[bridge](fixture.ctx)).ok, true)
      assert.notEqual(fixture.minted.length, 0)
    }
  })

  test(`${bridge} keeps its old behaviour while the flag is off`, async () => {
    const fixture = pluginFixture(STRAIGHT_BOARD_UNVERIFIED, false)

    assert.equal((await bridges(fixture)[bridge](fixture.ctx)).ok, true)
  })
}

async function emailSignIn({ path = '/magic-link/verify', update = { emailVerified: true }, enabled = true } = {}) {
  const fixture = pluginFixture(STRAIGHT_BOARD_VERIFIED, enabled)
  const plugin = load('src/lib/auth/legacyCookiePlugin.ts', fixture.mocks).legacyCookiePlugin()
  const request = new Request(`https://app.hypertask.ai/api/auth${path}`)
  const ctx = { ...fixture.ctx, path, request, context: { newSession: { user: { id: '6' }, session: { token: 'current' } } } }
  await plugin.init().options.databaseHooks.user.update.before(update, ctx)
  await plugin.hooks.after[0].handler(ctx)
  await plugin.hooks.after[0].handler(ctx)
  return fixture.ended
}

test('a Better Auth email sign-in that proves the address ends earlier sessions once, before new cookies', async () => {
  const expected = [{ args: [6, { exceptBetterAuthToken: 'current' }], mintedBefore: 0 }]

  assert.deepEqual(await emailSignIn(), expected)
  assert.deepEqual(await emailSignIn({ path: '/sign-in/email-otp' }), expected)
})

test('other profile changes, other paths and a switched off flag end no sessions', async () => {
  assert.deepEqual(await emailSignIn({ update: { name: 'Owner' } }), [])
  assert.deepEqual(await emailSignIn({ path: '/update-user' }), [])
  assert.deepEqual(await emailSignIn({ enabled: false }), [])
})
