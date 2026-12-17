const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

const config = readFileSync('playwright.config.smoke.ts', 'utf8')
const spec = readFileSync('e2e/smoke/onboarding-sidebar.spec.ts', 'utf8')

test('onboarding sidebar smoke rides both Desktop and Mobile projects', () => {
  for (const project of ['Desktop', 'Mobile']) {
    const line = config.split('\n').find((item) => item.includes(`name: '${project}'`) && item.includes('testMatch:'))
    assert.ok(line, project)
    assert.match(line, /onboarding-sidebar/)
    assert.match(line, /\\\.spec\\\.ts/)
  }
})

test('onboarding sidebar smoke covers the getting-started guide, Variant A choices and mobile overflow', () => {
  assert.match(spec, /from '\.\/lib\/appReady'/)
  assert.match(spec, /\/getting-started\.md/)
  assert.match(spec, /welcome_ai=1/)
  assert.match(spec, /\.modal\.show/)
  for (const choice of ['Connect my coding agent', 'Build a board for my project', 'Just let me look around']) {
    assert.ok(spec.includes(choice), choice)
  }
  assert.match(spec, /testInfo\.project\.name === 'Mobile'/)
  assert.match(spec, /scrollWidth <= window\.innerWidth \+ 1/)
})

test('onboarding sidebar smoke stays read-only on production post-deploy runs', () => {
  const guard = spec.indexOf("if (process.env.BROWSER_SMOKE_PR && process.env.SMOKE_POSTDEPLOY !== '1')")
  assert.ok(guard > 0)
  const dismiss = spec.slice(guard)
  assert.ok(dismiss.includes('\\/api\\/users\\/ai-connection-status'))
  assert.match(dismiss, /mode=overlay/)
  assert.match(dismiss, /Just let me look around/)
  assert.match(dismiss, /toBeHidden\(\)/)
})
