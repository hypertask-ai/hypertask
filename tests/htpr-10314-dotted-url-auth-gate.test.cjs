const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule, root } = require('./helpers/loadModule.cjs')

const originalSecret = process.env.SESSION_SECRET
const originalLog = console.log
process.env.SESSION_SECRET = 'htpr-10314-local-session-fixture'
console.log = () => {}
test.after(() => {
  console.log = originalLog
  if (originalSecret === undefined) delete process.env.SESSION_SECRET
  else process.env.SESSION_SECRET = originalSecret
})

const sessionEdge = loadModule('src/lib/auth/sessionEdge.ts')
const identity = loadModule('src/lib/auth/cookieIdentity.ts', { '@/lib/auth/sessionEdge': sessionEdge })

function loadProxy() {
  return loadModule('src/proxy.ts', {
    'next/server': { NextRequest, NextResponse },
    './utils/serverActions': { isMobileDevice: () => false },
    './utils/helperFunctions/helperFunctions': { canAccessTrialPage: () => true },
    '@/lib/net/contentEncoding': { refusedContentEncoding: () => undefined },
    '@/lib/auth/safeReturnTo': { parseSafeReturnTo: () => null },
    '@/lib/auth/sessionEdge': sessionEdge,
    '@/lib/auth/cookieIdentity': identity,
    '@/lib/auth/sessionRevocation': { isSessionTokenRevoked: async () => false },
    '@/lib/telemetry/signupAnalytics': { recordServerCapture: () => {} },
    '@/lib/routing/detailWithoutTicket': { detailWithoutTicketRedirect: () => null },
    '@/lib/tutorial/keyboardShortcutTutorial': {
      isKeyboardShortcutTutorialPath: () => false,
      hasKeyboardShortcutTutorialQuery: () => false,
      removeKeyboardShortcutTutorialQuery: () => {},
    },
  }).default
}

function signedOutRequest(route) {
  return new NextRequest(`https://app.hypertask.ai${route}`, { headers: { cookie: '' } })
}

test('proxy redirects signed-out dotted dynamic routes to login', async () => {
  const proxy = loadProxy()
  for (const route of ['/agents/a.b', '/chat/a.b', '/settings/a.b', '/project/x.y']) {
    const response = await proxy(signedOutRequest(route))
    assert.equal(response.status, 307, route)
    assert.equal(new URL(response.headers.get('location')).pathname, '/login', route)
  }
})

test('proxy lets static assets and well-known routes pass through signed out', async () => {
  const proxy = loadProxy()
  for (const route of ['/favicon.ico', '/loginLogoMain.png', '/manifest.json', '/robots.txt', '/.well-known/oauth-authorization-server']) {
    const response = await proxy(signedOutRequest(route))
    assert.equal(response.headers.get('x-middleware-next'), '1', route)
    assert.equal(response.headers.has('location'), false, route)
  }
})

test('server pages verify the signed session before rendering', () => {
  const pages = [
    'src/app/agents/[agentId]/page.tsx',
    'src/app/agents/page.tsx',
    'src/app/agents/chat/page.tsx',
    'src/app/chat/[sessionId]/page.tsx',
    'src/app/chat/page.tsx',
    'src/app/settings/[[...section]]/page.tsx',
  ]
  for (const file of pages) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    assert.match(source, /import \{ requireServerCookieUser \} from "@\/lib\/auth\/serverUser";/, file)
    assert.match(source, /await requireServerCookieUser\("\/login"\)/, file)
    assert.doesNotMatch(source, /nookies_user/, file)
  }
})
