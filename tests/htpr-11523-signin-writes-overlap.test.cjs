const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const flush = () => new Promise((resolve) => setImmediate(resolve))

function harness() {
  const existing = { id: 7, email: 'ada@example.test', UserSetting: { id: 70 } }
  const reloaded = { ...existing, displayName: 'Ada', userPicture: { id: 71 } }
  const calls = { account: [], started: [], args: {}, reloads: [] }
  const releases = {}
  const write = (name) => (...args) => {
    calls.started.push(name)
    calls.args[name] = args
    return new Promise((resolve) => { releases[name] = resolve })
  }
  const signIn = loadModule('src/utils/controllers/users/update_or_create_user.ts', {
    '@/lib/telemetry/signupIdentityLink': { recordSignupIdentityLink: async () => null },
    '@/lib/prisma': {
      googleAccount: { findFirst: async (query) => { calls.account.push(query); return { id: 'ga-7' } } },
      user: { update: write('user'), findFirst: async (query) => { calls.reloads.push(query); return reloaded } },
      userSetting: { update: write('setting') },
    },
    '@/lib/configs/auth.config': { onboarding: { shouldSkipInteractive: false, skipOnboarding: false } },
    '@/lib/configs/general.config': { generalConfig: { defaultPhotoURL: 'photo' } },
    '@/lib/telemetry/analyticsIntents': { enqueueOutsideSaveAndProcessSoon: async (work) => work() },
    '@/lib/telemetry/signupCompleted': { enqueueSignupCompleted: async () => 'signup-intent' },
    './provisionNewUser': { provisionNewUser: async () => existing, updateUserProfilePicture: write('picture') },
    './findUserByEmail': { findUserByEmail: async () => existing },
    './resumeIncompleteSignup': { resumeIncompleteSignup: async () => false },
  }).default
  const start = (skipInteractive) =>
    signIn(existing.email, { displayName: 'Ada', photoURL: 'ada.png' }, skipInteractive, false)
  return { calls, releases, reloaded, start }
}

async function assertWritesOverlapBeforeReload({ skipInteractive, expectedWrites }) {
  const { calls, releases, reloaded, start } = harness()
  const originalLog = console.log
  console.log = () => {}
  try {
    const pending = start(skipInteractive)
    await flush()
    assert.deepEqual([...calls.started].sort(), expectedWrites)
    for (const name of expectedWrites) {
      assert.equal(calls.reloads.length, 0)
      releases[name]()
      await flush()
    }
    const result = await pending
    assert.equal(calls.reloads.length, 1)
    assert.equal(result.status, 200)
    assert.equal(result.res.user, reloaded)
    assert.equal(result.res.isNewUser, false)
  } finally {
    Object.values(releases).forEach((release) => release())
    console.log = originalLog
  }
  return calls
}

test('an existing-user sign-in overlaps its three writes and reloads after all of them settle', async () => {
  const calls = await assertWritesOverlapBeforeReload({
    skipInteractive: true,
    expectedWrites: ['picture', 'setting', 'user'],
  })
  assert.deepEqual(calls.account, [{ where: { userId: 7 }, select: { id: true } }])
  assert.deepEqual(calls.args.user, [
    { where: { id: 7 }, data: { accountId: 'ga-7', displayName: 'Ada' }, select: { id: true } },
  ])
  assert.deepEqual(calls.args.picture, [7, 'ada.png', 'Ada'])
  assert.deepEqual(calls.args.setting, [
    { where: { id: 70 }, data: { onboardingTutorialStatus: true }, select: { id: true } },
  ])
})

test('an interactive sign-in skips the setting write and still overlaps the other two', async () => {
  const calls = await assertWritesOverlapBeforeReload({
    skipInteractive: false,
    expectedWrites: ['picture', 'user'],
  })
  assert.equal(calls.args.setting, undefined)
})
