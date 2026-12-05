const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'htpr-10017-test-secret'
process.env.NEXT_PUBLIC_BASEURL = 'https://app.example.test'

function post(path, body) {
  return new NextRequest(`https://app.example.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function body(response) {
  return response.json()
}

function instantSignupRoute() {
  const signupContexts = []
  const route = loadModule('src/app/api/auth/instant-signup/route.ts', {
    '@/lib/auth/signupAttributionContext': {
      createSignupContext: async (input) => { signupContexts.push(input); return null },
      consumeSignupContext: async () => {},
    },
    '@/utils/controllers/users/update_or_create_user': { default: async () => ({ status: 500 }) },
    '@/utils/controllers/users/findUserByEmail': {
      findUserByEmail: async (email) => ({ id: 1, email }),
    },
    '@/lib/services/verificationCodeService': {
      VerificationCodeService: { isRateLimited: () => ({ limited: false, waitTime: 0 }) },
    },
    '@/utils/controllers/users/provisionFirstWorkspace': { provisionFirstWorkspace: async () => ({}) },
    '@/lib/constants/constants': { companyRoleOptions: ['Founder'], companySizeOptions: ['1-10'] },
    '@/lib/email/sendEmail': { sendEmail: async () => {} },
    '@/lib/telemetry/signupAnalytics': { signupAttributionFromHeaders: () => ({}) },
    '@/lib/auth/session': { SESSION_COOKIE: 'session' },
    '@/lib/flags': { FEATURE_FLAG_OWNER_USER_ID: 1, isFeatureEnabled: async () => false },
    '@/lib/flags/definitions/htpr-7294-daily-funnel-probe': { HTPR_7294_DAILY_FUNNEL_PROBE_FLAG: 'probe' },
    '@/lib/funnelProbe/inbox': { storeProbeVerificationLink: async () => {}, isProbeRecipientEmail: () => false },
    '@/lib/funnelProbe/signupGuard': { gateProbeInstantSignup: async () => ({ ok: true }) },
  })
  return { route, signupContexts }
}

function sendEmailLinkRoute(rateLimit) {
  return loadModule('src/app/api/auth/send-email-link/route.ts', {
    '@/lib/auth/signupAttributionContext': {
      createSignupContext: async () => null,
      bindSignupCodeContext: async () => {},
    },
    '@/lib/services/verificationCodeService': {
      VerificationCodeService: {
        isRateLimited: () => rateLimit,
        generateCode: () => '123456',
        storeCode: async () => {},
      },
    },
    '@/lib/auth/safeReturnTo': { parseSafeReturnTo: (value) => (typeof value === 'string' && value.startsWith('/') ? value : null) },
    '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
    '@/lib/auth/requestBaseUrl': { getRequestBaseUrl: () => 'https://app.example.test' },
    '@/lib/email/sendEmail': { sendEmail: async () => {} },
    '@/lib/prisma': { default: {} },
    '@/utils/controllers/users/findUserByEmail': { findUserByEmail: async () => null },
    '@/lib/flags': { isFeatureEnabled: async () => false },
    '@/lib/flags/keys': { HTPR_7032_EMAIL_EXPIRY_COPY_FLAG: 'expiry', HTPR_7553_EMAIL_STRAIGHT_BOARD_FLAG: 'straight' },
    '@/lib/auth/emailStraightBoard': {
      finishStraightBoardEmailSignup: async () => ({ ok: false }),
      sendSignupVerificationEmail: async () => {},
    },
    '@/lib/telemetry/signupAnalytics': { signupAttributionFromHeaders: () => ({}) },
    '@/lib/auth/unverifiedEmailAccount': { unverifiedEmailAccount: async () => 'allowed' },
  })
}

function verifyCodeRoute() {
  return loadModule('src/app/api/auth/verify-code/route.ts', {
    '@/lib/onboarding/emails/welcome': { maybeSendWelcomeEmail: async () => {} },
    '@/lib/onboarding/emails/agentNudge': { maybeScheduleAgentNudge: async () => {} },
    '@/lib/auth/signupAttributionContext': { takeSignupCodeContext: async () => null },
    '@/lib/services/verificationCodeService': { VerificationCodeService: { verifyCode: async () => null } },
    '@/lib/auth/emailCodeRateLimit': {
      getEmailCodeClientIp: () => '203.0.113.7',
      claimEmailCodeAttempt: async () => ({ ipAllowed: true, emailAllowed: true }),
    },
    '@vercel/functions': { waitUntil: () => {} },
    '@/utils/controllers/users/update_or_create_user': { default: async () => ({ status: 500 }) },
    '@/models/model': {},
    '@/lib/configs/auth.config': { default: { onboarding: { shouldSkipInteractive: false, skipOnboarding: true } } },
    '@/utils/controllers/users/autoJoinByEmailDomain': { default: async () => {} },
    '@/utils/controllers/users/provisionFirstWorkspace': { provisionFirstWorkspace: async () => ({}) },
    '@/lib/constants/constants': { companyRoleOptions: ['Founder'], companySizeOptions: ['1-10'] },
    '@/lib/prisma': { default: {} },
    '@/lib/auth/requestBaseUrl': { getRequestBaseUrl: () => 'https://app.example.test' },
    '@/lib/auth/session': {
      SESSION_COOKIE: 'session',
      SESSION_TTL_SECONDS: 60,
      clearBetterAuthSessionCookies: () => {},
      sessionCookieOptions: () => ({}),
      signSession: () => 'signed',
    },
    '@/utils/controllers/demo/adoptGuestBoards': { adoptGuestBoards: async () => {} },
    '@/utils/controllers/demo/resolveLoginBoard': { resolveLoginBoard: async () => undefined },
    '@/lib/auth/slimUserCookie': { slimUserForCookie: (user) => user },
    '@/lib/auth/themeCookie': { seedResponseThemeCookie: () => {} },
    '@/lib/telemetry/signupAnalytics': { signupAttributionFromHeaders: () => ({}) },
    '@/lib/auth/sessionRevocation': { revokeOtherUserSessions: async () => true },
  })
}

function verifyEmailTokenRoute() {
  return loadModule('src/app/api/auth/verify-email-token/route.ts', {
    '@/lib/onboarding/emails/welcome': { maybeSendWelcomeEmail: async () => {} },
    '@/lib/onboarding/emails/agentNudge': { maybeScheduleAgentNudge: async () => {} },
    '@/utils/controllers/users/update_or_create_user': { default: async () => ({ status: 500 }) },
    '@/models/model': {},
    '@/lib/configs/auth.config': { default: { onboarding: { shouldSkipInteractive: false, skipOnboarding: true } } },
    '@/utils/controllers/users/autoJoinByEmailDomain': { default: async () => {} },
    '@/utils/controllers/users/provisionFirstWorkspace': { provisionFirstWorkspace: async () => ({}) },
    '@/lib/constants/constants': { companyRoleOptions: ['Founder'], companySizeOptions: ['1-10'] },
    '@/lib/prisma': { default: {} },
    '@/lib/auth/session': {
      SESSION_COOKIE: 'session',
      SESSION_TTL_SECONDS: 60,
      clearBetterAuthSessionCookies: () => {},
      sessionCookieOptions: () => ({}),
      signSession: () => 'signed',
    },
    '@/lib/auth/requestBaseUrl': { getRequestBaseUrl: () => 'https://app.example.test' },
    '@/utils/controllers/demo/adoptGuestBoards': { adoptGuestBoards: async () => {} },
    '@/utils/controllers/demo/resolveLoginBoard': { resolveLoginBoard: async () => undefined },
    '@/lib/auth/slimUserCookie': { slimUserForCookie: (user) => user },
    '@/lib/auth/themeCookie': { seedResponseThemeCookie: () => {} },
    '@/lib/telemetry/signupAnalytics': { signupAttributionFromHeaders: () => ({}) },
    '@/lib/auth/emailLinkToken': { consumeEmailLinkToken: async () => true },
    '@/lib/auth/sessionRevocation': { revokeOtherUserSessions: async () => true },
  })
}

test('instant signup rejects a body without a usable email', async () => {
  const { route } = instantSignupRoute()
  for (const payload of [{}, { email: '' }, { email: 7 }, { email: null }, { utmData: { utm_source: 'x' } }]) {
    const response = await route.POST(post('/api/auth/instant-signup', payload))
    assert.equal(response.status, 400)
    assert.deepEqual(await body(response), { success: false, error: 'Email is required' })
  }
})

test('instant signup accepts an email without optional metadata', async () => {
  const { route, signupContexts } = instantSignupRoute()
  const response = await route.POST(post('/api/auth/instant-signup', { email: 'person@example.test' }))
  assert.equal(response.status, 200)
  assert.equal((await body(response)).success, true)
  assert.deepEqual(signupContexts, [undefined])
})

test('instant signup accepts utm data and signup context and keeps its success body', async () => {
  const { route, signupContexts } = instantSignupRoute()
  const response = await route.POST(post('/api/auth/instant-signup', {
    email: 'Person@Example.test',
    utmData: { utm_source: 'newsletter', utm_medium: 'email' },
    signupContext: { consent: 'all', anonymousId: 'anon-1' },
  }))

  assert.equal(response.status, 200)
  assert.deepEqual(await body(response), {
    success: true,
    message: 'Account created successfully! Please check your email to verify your account.',
  })
  assert.deepEqual(signupContexts, [{ consent: 'all', anonymousId: 'anon-1' }])
})

test('send email link rejects a body without a usable email', async () => {
  const route = sendEmailLinkRoute({ limited: false, waitTime: 0 })
  for (const payload of [{}, { email: '' }, { email: false }, { email: ['a@b.test'] }]) {
    const response = await route.POST(post('/api/auth/send-email-link', payload))
    assert.equal(response.status, 400)
    assert.deepEqual(await body(response), { success: false, error: 'Email is required' })
  }
})

test('send email link accepts an email without optional metadata', async () => {
  const route = sendEmailLinkRoute({ limited: true, waitTime: 42 })
  const response = await route.POST(post('/api/auth/send-email-link', { email: 'person@example.test' }))
  assert.equal(response.status, 429)
  assert.equal((await body(response)).waitTime, 42)
})

test('send email link keeps the address check ahead of the rate limit', async () => {
  const route = sendEmailLinkRoute({ limited: true, waitTime: 42 })
  const response = await route.POST(post('/api/auth/send-email-link', { email: 'not-an-email', utmData: {} }))
  assert.equal(response.status, 400)
  assert.deepEqual(await body(response), { success: false, error: 'Please enter a valid email address.' })
})

test('send email link accepts the invite payload the login page sends with nulls and reaches the rate limit', async () => {
  const route = sendEmailLinkRoute({ limited: true, waitTime: 42 })
  const response = await route.POST(post('/api/auth/send-email-link', {
    email: 'person@example.test',
    utmData: { utm_source: 'newsletter' },
    signupContext: { consent: 'essential' },
    inviteData: { project: 'board', key: null, projectId: null },
    returnTo: null,
  }))

  assert.equal(response.status, 429)
  assert.deepEqual(await body(response), {
    success: false,
    error: 'Please wait 42 seconds before requesting another code',
    waitTime: 42,
  })
})

test('verify code rejects a body missing the code, the email or both', async () => {
  const route = verifyCodeRoute()
  for (const payload of [{}, { code: '123456' }, { email: 'person@example.test' }, { code: '', email: 'person@example.test' }, { code: 123456, email: 'person@example.test' }]) {
    const response = await route.POST(post('/api/auth/verify-code', payload))
    assert.equal(response.status, 400)
    assert.deepEqual(await body(response), { success: false, error: 'Email and verification code are required' })
  }
})

test('verify code lets a valid payload through to the code check with a null variant', async () => {
  const route = verifyCodeRoute()
  const response = await route.POST(post('/api/auth/verify-code', {
    code: '123456',
    email: 'person@example.test',
    abTestVariant: null,
    shouldSkipInteractive: false,
    currentBrowserUrl: 'https://app.example.test/login',
  }))

  assert.equal(response.status, 400)
  assert.deepEqual(await body(response), { success: false, error: 'Invalid or expired verification code' })
})

test('verify email token rejects a body without a usable token', async () => {
  const route = verifyEmailTokenRoute()
  for (const payload of [{}, { token: '' }, { token: 0 }, { token: { value: 'x' } }]) {
    const response = await route.POST(post('/api/auth/verify-email-token', payload))
    assert.equal(response.status, 400)
    assert.deepEqual(await body(response), { success: false, error: 'Token is required' })
  }
})

test('verify email token lets a valid payload through to the token check', async () => {
  const route = verifyEmailTokenRoute()
  const response = await route.POST(post('/api/auth/verify-email-token', {
    token: 'not-a-real-jwt',
    abTestVariant: null,
    shouldSkipInteractive: true,
  }))

  assert.equal(response.status, 400)
  assert.deepEqual(await body(response), { success: false, error: 'Invalid or expired token' })
})
