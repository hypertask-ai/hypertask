const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

function loadRoute(authContext) {
  const calls = { auth: 0, unauthorized: 0 }
  const stubs = {
    'next/server': {
      NextResponse: {
        json: (body, init = {}) => ({
          body,
          status: init.status ?? 200,
          headers: init.headers ?? {},
        }),
      },
    },
    '@/lib/mcp/auth': {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => {
        calls.auth += 1
        return authContext
      },
      mcpUnauthorizedResponse: async () => {
        calls.unauthorized += 1
        return {
          body: { success: false, reason: 'missing_token' },
          status: 401,
        }
      },
    },
  }
  stubs['@/lib/mcp/routeWrapper'] = require('./helpers/mcp-route-wrapper.cjs').loadRouteWrapper(stubs)
  return { ...loadModule('src/app/api/mcp/[...notFound]/route.ts', stubs), calls }
}

const request = { headers: new Headers() }

test('an anonymous caller cannot distinguish an unknown MCP path from a real one', async () => {
  const route = loadRoute(null)

  const response = await route.GET(request)

  assert.equal(response.status, 401)
  assert.equal(response.body.reason, 'missing_token')
  assert.equal(route.calls.auth, 1)
  assert.equal(route.calls.unauthorized, 1)
})

test('an authenticated caller still receives not found for an unknown MCP path', async () => {
  const route = loadRoute({ user: { id: 6, email: 'user@example.com' }, agentId: null })

  const response = await route.GET(request)

  assert.equal(response.status, 404)
  assert.deepEqual(response.body, {
    success: false, error: 'Not found', code: 'not_found',
    type: 'about:blank', title: 'Not Found', status: 404, detail: 'No API route matches this path and method.',
  })
  assert.equal(route.calls.auth, 1)
  assert.equal(route.calls.unauthorized, 0)
})
