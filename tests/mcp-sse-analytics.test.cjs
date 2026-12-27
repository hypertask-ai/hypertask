const assert = require('node:assert/strict')
const test = require('node:test')
const { loadModule } = require('./helpers/loadModule.cjs')

const stubs = { 'server-only': {} }
const captures = []
const scheduled = []
const response = new Response('legacy transport response', {
  headers: { 'content-type': 'text/event-stream' },
})
let failCapture = false
let failSchedule = false
let authenticated = true
let failBody = false
let clientAvailable = true

function source(file, exports) {
  stubs[`@/${file.replace(/^src\//, '').replace(/\.ts$/, '')}`] = exports
}

source('src/lib/mcp-server/legacy-sse.ts', {
  isLegacySseRequest: (request) => ['/sse', '/message'].includes(new URL(request.url).pathname),
  handleLegacySseRequest: async () => response,
})
source('src/lib/flags.ts', {
  isFeatureEnabled: async () => false,
})
source('src/lib/prisma.ts', { __esModule: true, default: new Proxy({}, {
  get: () => { throw new Error('Analytics tests must not access the database') },
}) })
source('src/lib/mcp-server/tools.ts', { MCP_TOOLS: [] })
source('src/lib/mcp-server/listQueryContract.ts', { resolvePortableTools: () => [] })
source('src/lib/mcp/auth.ts', {
  extractBearerToken: () => 'test-token',
  validateMcpAuth: async () => authenticated ? { user: { id: 2343 } } : null,
})
source('src/lib/telemetry/signupAnalytics.ts', {
  postHogClient: () => clientAvailable ? {
    captureImmediate: async (capture) => {
      if (failCapture) throw new Error('analytics unavailable')
      captures.push(capture)
    },
  } : undefined,
})
stubs['mcp-handler'] = {
  createMcpHandler: () => async () => response,
  withMcpAuth: (handler) => handler,
}
stubs['@vercel/functions'] = {
  waitUntil: (promise) => {
    scheduled.push(promise)
    if (failSchedule) throw new Error('scheduling unavailable')
  },
}
class McpAttachmentRequestBodyError extends Error {
  status = 413
}
source('src/lib/mcp/attachments/readRequestBody.ts', {
  McpAttachmentRequestBodyError,
  readRequestBytesWithCap: async (request) => {
    if (failBody) throw new McpAttachmentRequestBodyError('body too large')
    return new Uint8Array(await request.arrayBuffer())
  },
})
stubs['./signupAnalytics'] = stubs['@/lib/telemetry/signupAnalytics']
stubs['./legacy-sse'] = stubs['@/lib/mcp-server/legacy-sse']
stubs['./tools'] = stubs['@/lib/mcp-server/tools']
stubs['./listQueryContract'] = stubs['@/lib/mcp-server/listQueryContract']
const options = { cache: new Map() }
const routes = {
  '/sse': loadModule('src/app/sse/route.ts', stubs, options),
  '/message': loadModule('src/app/message/route.ts', stubs, options),
  '/mcp': loadModule('src/app/mcp/route.ts', stubs, options),
}

async function call(endpoint, method = 'GET') {
  captures.length = 0
  scheduled.length = 0
  const request = new Request(`https://app.hypertask.ai${endpoint}?sessionId=private-session`, {
    method,
    headers: { Authorization: 'Bearer private-token', 'User-Agent': 'legacy-client/1.0' },
    ...(method === 'POST' ? { body: '{}' } : {}),
  })
  const result = await routes[endpoint][method](request)
  await Promise.all(scheduled)
  return result
}

test('each legacy route and supported method captures verified identity and request metadata once without changing the response', async () => {
  for (const endpoint of ['/sse', '/message']) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const before = Date.now()
      assert.equal(await call(endpoint, method), response)
      assert.equal(captures.length, 1)
      const capture = captures[0]
      assert.equal(capture.event, 'mcp_legacy_sse_request')
      assert.equal(capture.distinctId, '2343')
      assert.equal(capture.properties.endpoint, endpoint)
      assert.equal(capture.properties.user_id, 2343)
      assert.equal(capture.properties.user_agent, 'legacy-client/1.0')
      assert.equal(capture.properties.method, method)
      assert.equal(capture.properties.timestamp, capture.timestamp.toISOString())
      assert.ok(capture.timestamp.getTime() >= before)
      assert.ok(capture.timestamp.getTime() <= Date.now())
      assert.ok(!JSON.stringify(capture).includes('private-token'))
      assert.ok(!JSON.stringify(capture).includes('private-session'))
    }
  }
})

test('unauthenticated attempts are counted but never attributed to a verified user', async () => {
  authenticated = false
  try {
    assert.equal((await call('/sse')).status, 401)
    assert.equal(captures.length, 1)
    assert.equal(captures[0].properties.user_id, null)
    assert.match(captures[0].distinctId, /^mcp-sse-anonymous:/)
    assert.equal(captures[0].properties.$process_person_profile, false)
  } finally {
    authenticated = true
  }
})

test('oversized legacy requests are still counted and preserve the rejection', async () => {
  failBody = true
  try {
    assert.equal((await call('/message', 'POST')).status, 413)
    assert.equal(captures.length, 1)
    assert.equal(captures[0].properties.user_id, null)
  } finally {
    failBody = false
  }
})

test('PUT, PATCH and DELETE on /mcp return JSON Problem Details with Allow and CORS headers', async () => {
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const result = await call('/mcp', method)
    const detail = `Method ${method} not allowed. Allowed: POST, OPTIONS`
    assert.equal(result.status, 405)
    assert.equal(result.headers.get('content-type'), 'application/problem+json')
    assert.equal(result.headers.get('allow'), 'POST, OPTIONS')
    assert.equal(result.headers.get('access-control-allow-origin'), '*')
    assert.equal(result.headers.get('access-control-allow-methods'), 'POST, OPTIONS')
    assert.deepEqual(await result.json(), {
      success: false, code: 'method_not_allowed', type: 'about:blank', title: 'Method Not Allowed',
      status: 405, detail, instance: '/mcp', error: detail,
    })
  }
})

test('the current /mcp transport does not contribute to the legacy counter', async () => {
  assert.equal((await call('/mcp')).status, 405)
  assert.equal(captures.length, 0)
  assert.equal(scheduled.length, 0)
})

test('analytics rejection, unavailable configuration and scheduling failure never alter client responses', async () => {
  failCapture = true
  try {
    assert.equal(await call('/sse'), response)
  } finally {
    failCapture = false
  }
  clientAvailable = false
  try {
    assert.equal(await call('/sse'), response)
    assert.equal(scheduled.length, 0)
  } finally {
    clientAvailable = true
  }
  failSchedule = true
  try {
    assert.equal(await call('/message'), response)
    assert.equal(captures.length, 1)
  } finally {
    failSchedule = false
  }
})
