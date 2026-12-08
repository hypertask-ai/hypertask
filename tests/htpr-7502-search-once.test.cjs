require('./helpers/register-server-only.cjs')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadModule } = require('./helpers/loadModule.cjs')

test('the search page asks for one search only on a full page load for the signed-in user', async () => {
  let rsc = null
  let sessionUserId = 985
  const Page = loadModule('src/app/search/page.tsx', {
    'next/headers': {
      cookies: async () => ({ get: () => ({ value: JSON.stringify({ id: 985 }) }) }),
      headers: async () => new Headers(rsc ? { rsc } : {}),
    },
    '@/lib/auth/getSessionUser': { getSessionUser: async () => sessionUserId === null ? null : { userId: sessionUserId } },
    '@/lib/flags': { isFeatureEnabled: async () => false },
    './SearchComp': { default: () => null },
    './startServerSearch': { startServerSearch: async () => null },
  }).default
  const searchOnce = async () => (await Page({ searchParams: Promise.resolve({ searchTerm: 'Result' }) })).props.children.props.searchOnce
  assert.equal(await searchOnce(), true)
  rsc = '1'
  assert.equal(await searchOnce(), false, 'in-app navigation keeps today\'s search')
  rsc = null
  sessionUserId = 7
  assert.equal(await searchOnce(), false, 'a user cookie for another user keeps today\'s search')
})
