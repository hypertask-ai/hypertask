const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

const prodSpec = readFileSync('e2e/smoke/prod.spec.ts', 'utf8')
const spec = readFileSync('e2e/smoke/lib/onboardingSidebarSmoke.ts', 'utf8')

test('onboarding sidebar smoke is registered in prod.spec.ts for PR and post-deploy runs', () => {
  assert.match(prodSpec, /import \{ registerOnboardingSidebarSmoke \} from '\.\/lib\/onboardingSidebarSmoke'/)
  assert.match(prodSpec, /^registerOnboardingSidebarSmoke\(\)$/m)
  assert.match(spec, /export function registerOnboardingSidebarSmoke\(\)/)
})

test('onboarding sidebar smoke covers the getting-started guide, Variant A choices and mobile overflow', () => {
  assert.match(spec, /from '\.\.\/lib\/appReady'/)
  assert.match(spec, /\/getting-started\.md/)
  assert.match(spec, /welcome_ai=1/)
  assert.match(spec, /\.modal\.show/)
  for (const choice of ['Connect my coding agent', 'Build a board for my project', 'Just let me look around']) {
    assert.ok(spec.includes(choice), choice)
  }
  assert.match(spec, /testInfo\.project\.name === 'Mobile'/)
  assert.match(spec, /scrollWidth <= window\.innerWidth \+ 1/)
})

test('onboarding sidebar smoke handles already-connected QA accounts and stays read-only on post-deploy', () => {
  assert.match(spec, /One-prompt setup|Agent connected/)
  const guard = spec.indexOf("if (process.env.BROWSER_SMOKE_PR && process.env.SMOKE_POSTDEPLOY !== '1')")
  assert.ok(guard > 0)
  const dismiss = spec.slice(guard)
  assert.ok(dismiss.includes('\\/api\\/users\\/ai-connection-status'))
  assert.match(dismiss, /mode=overlay/)
  assert.match(dismiss, /Just let me look around/)
  assert.match(dismiss, /toBeHidden\(\)/)
})
