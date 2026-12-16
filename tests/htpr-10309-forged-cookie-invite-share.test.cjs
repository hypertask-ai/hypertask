const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')

const originalSecret = process.env.SESSION_SECRET
const originalLog = console.log
process.env.SESSION_SECRET = 'htpr-10309-local-session-fixture'
console.log = () => {}
test.after(() => {
  console.log = originalLog
  if (originalSecret === undefined) delete process.env.SESSION_SECRET
  else process.env.SESSION_SECRET = originalSecret
})

const session = loadModule('src/lib/auth/session.ts')
const edge = loadModule('src/lib/auth/sessionEdge.ts')
const identity = loadModule('src/lib/auth/cookieIdentity.ts', { '@/lib/auth/sessionEdge': edge })
const notRevoked = { isSessionTokenRevoked: async () => false }

const forged = JSON.stringify({ id: 42 })
const signedProfile = JSON.stringify({ id: 42, displayName: 'Member', email: 'member@example.test' })

function loadProxy() {
  return loadModule('src/proxy.ts', {
    'next/server': { NextRequest, NextResponse },
    './utils/serverActions': { isMobileDevice: () => false },
    './utils/helperFunctions/helperFunctions': { canAccessTrialPage: () => true },
    '@/lib/net/contentEncoding': { refusedContentEncoding: () => undefined },
    '@/lib/auth/safeReturnTo': { parseSafeReturnTo: () => null },
    '@/lib/auth/sessionEdge': edge,
    '@/lib/auth/cookieIdentity': identity,
    '@/lib/auth/sessionRevocation': notRevoked,
    '@/lib/telemetry/signupAnalytics': { recordServerCapture: () => {} },
    '@/lib/routing/detailWithoutTicket': { detailWithoutTicketRedirect: () => null },
    '@/lib/tutorial/keyboardShortcutTutorial': {
      isKeyboardShortcutTutorialPath: () => false, hasKeyboardShortcutTutorialQuery: () => false,
    },
  }).default
}

function pageRequest(route, cookies) {
  const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ')
  return new NextRequest(`https://app.hypertask.ai${route}`, { headers: { cookie } })
}

function assertSignedOutToLogin(response) {
  assert.equal(response.status, 307)
  assert.equal(new URL(response.headers.get('location')).pathname, '/login')
  const cleared = response.headers.getSetCookie().join('\n')
  for (const name of ['nookies_user', 'ht_session']) assert.match(cleared, new RegExp(`${name}=;`))
}

test('proxy sends a forged partial cookie on /invite and /share to login and clears it', async () => {
  const proxy = loadProxy()
  for (const route of ['/invite?key=test', '/share?id=test']) {
    assertSignedOutToLogin(await proxy(pageRequest(route, { nookies_user: forged })))
    assertSignedOutToLogin(await proxy(pageRequest(route, { nookies_user: forged, ht_session: session.signSession({ id: 7 }) })))
    assertSignedOutToLogin(await proxy(pageRequest(route, { nookies_user: '{not json' })))
  }
})

test('proxy still lets signed-out and signed-in visitors reach /invite and /share', async () => {
  const proxy = loadProxy()
  const token = session.signSession({ id: 42 })
  for (const route of ['/invite?key=test', '/share?id=test']) {
    for (const cookies of [{}, { nookies_user: forged, ht_session: token }, { nookies_user: signedProfile, ht_session: token }]) {
      const response = await proxy(pageRequest(route, cookies))
      assert.notEqual(response.headers.get('location') && new URL(response.headers.get('location')).pathname, '/login', JSON.stringify(cookies))
      assert.equal(response.headers.getSetCookie().some((line) => /^(nookies_user|ht_session)=;/.test(line)), false)
    }
  }
})

function pageHarness(jar, dbUser, extraStubs) {
  const calls = { lookups: [] }
  const stubs = {
    'next/headers': {
      cookies: async () => ({ get: (name) => (name in jar ? { name, value: jar[name] } : undefined) }),
      headers: async () => new Headers(),
    },
    'next/navigation': {
      redirect: (url) => { throw Object.assign(new Error(url), { digest: `NEXT_REDIRECT;replace;${url}` }) },
    },
    '@/lib/auth/sessionRevocation': notRevoked,
    '@/lib/configs/auth.config': { default: { cookies: { user: 'nookies_user' } } },
    '@/lib/prisma': { default: { user: { findUnique: async ({ where }) => { calls.lookups.push(where.id); return where.id === dbUser?.id ? dbUser : null } } } },
    ...extraStubs(calls),
  }
  return { stubs, calls }
}

function loadInvitePage(jar, dbUser) {
  const { stubs, calls } = pageHarness(jar, dbUser, (calls) => ({
    '@/utils/controllers/invite/getInvite': { default: async () => ({ json: { projectId: 5 } }) },
    '@/utils/controllers/members/invite': { default: async (...args) => { calls.invited = args; return { status: 200 } } },
    './InviteComp': { default: () => null },
  }))
  const page = loadModule('src/app/invite/page.tsx', stubs).default
  return { calls, open: (searchParams) => page({ searchParams: Promise.resolve(searchParams) }) }
}

test('invite page treats a forged cookie as signed out and never redeems', async () => {
  for (const jar of [
    { nookies_user: forged },
    { nookies_user: forged, ht_session: session.signSession({ id: 7 }) },
    { nookies_user: signedProfile, ht_session: 'unsigned' },
  ]) {
    const { calls, open } = loadInvitePage(jar, { id: 42, uid: 'member-42' })
    const page = await open({ key: 'test', projectId: '5' })
    assert.equal(page.props.inviteKey, 'test')
    assert.equal(calls.invited, undefined)
    await assert.rejects(open({}), { message: '/login' })
    assert.equal(calls.invited, undefined)
    assert.deepEqual(calls.lookups, [])
  }
})

test('invite page still redeems for a verified signed-in member and not for a verified guest', async () => {
  const jar = { nookies_user: forged, ht_session: session.signSession({ id: 42 }) }
  const member = loadInvitePage(jar, { id: 42, uid: 'member-42' })
  await assert.rejects(member.open({ key: 'test', projectId: '5', view: 'kanban' }), { message: '/project?id=5&view=kanban' })
  assert.deepEqual(member.calls.invited, [42, 5, 'test'])

  const guest = loadInvitePage(jar, { id: 42, uid: 'guest_demo' })
  const page = await guest.open({ key: 'test', projectId: '5' })
  assert.equal(page.props.inviteKey, 'test')
  assert.equal(guest.calls.invited, undefined)
})

function loadSharePage(jar, dbUser, membership) {
  const sharedTask = {
    id: 'test', projectId: 5, shareType: 'Domain', user: { email: 'owner@example.test' },
    task: { id: 1, projectId: 5, uniqueIndex: 9, project: { name: 'Board' } },
  }
  const { stubs, calls } = pageHarness(jar, dbUser, (calls) => ({
    '@/utils/controllers/tasks/getSharedTask': {
      getSharedTaskInfo: async () => sharedTask,
      isShareLinkLive: () => true,
      checkIfBoardMember: async (...args) => { calls.membership = args; return membership },
      getSharedComments: async () => ({ json: [] }),
      processSharedComments: () => ({}),
    },
    '@/lib/contexts/TaskDetail/TaskProvider': { TasksProvider: () => null },
    '@/lib/contexts/TaskDetail/FollowersProvider': { FollowersProvider: () => null },
    './SharedTaskDetailComp': { default: () => null },
    '@/components/PageComponents/TaskDetail/SharedTask/Footer/Footer': { default: () => null },
  }))
  const page = loadModule('src/app/share/page.tsx', stubs).default
  return { calls, open: () => page({ params: Promise.resolve({}), searchParams: Promise.resolve({ id: 'test' }) }) }
}

test('share page ignores a forged cookie: no membership check and no ticket redirect', async () => {
  for (const jar of [
    { nookies_user: forged },
    { nookies_user: forged, ht_session: session.signSession({ id: 7 }) },
  ]) {
    const { calls, open } = loadSharePage(jar, { id: 42, uid: 'member-42' }, 200)
    const page = await open()
    assert.equal(page.props.shareType, 'Domain')
    assert.equal(page.props.checkBoardMember, undefined)
    assert.equal(calls.membership, undefined)
  }
})

test('share page still sends a verified board member to the ticket', async () => {
  const jar = { nookies_user: forged, ht_session: session.signSession({ id: 42 }) }
  const { calls, open } = loadSharePage(jar, { id: 42, uid: 'member-42' }, 200)
  await assert.rejects(open(), { message: '/detail/project-5/9' })
  assert.deepEqual(calls.membership, [42, 5])
})
