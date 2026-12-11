const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

const read = (file) => readFileSync(file, 'utf8')

function shareTestBody() {
  const spec = read('e2e/smoke/prod.spec.ts')
  const body = /test\('open public task share signed out'[\s\S]*?\n\}\)\n/.exec(spec)?.[0]
  assert.ok(body, "e2e/smoke/prod.spec.ts has no 'open public task share signed out' test")
  return body
}

test('the share helper creates a public link through the real endpoint', () => {
  const helper = /export async function createShareLink\([\s\S]*?\n\}\n/.exec(read('e2e/smoke/lib/api.ts'))?.[0]
  assert.ok(helper, 'createShareLink is missing from e2e/smoke/lib/api.ts')
  assert.match(helper, /request\.post\('\/api\/share\/createShareLink', \{ data: \{ taskId, projectId \} \}\)/)
  assert.match(helper, /z\.object\(\{ data: z\.object\(\{ link: z\.string\(\) \}\) \}\)\.parse\(await res\.json\(\)\)\.data\.link/)
  assert.match(helper, /url\.pathname !== '\/share'/)
  assert.match(helper, /return `\/share\?id=\$\{shareId\}`/)
})

test('the signed-out share test drives a guest context and proves the page rendered', () => {
  const body = shareTestBody()
  assert.match(body, /storageState: \{ cookies: \[\], origins: \[\] \}/, 'the guest context would inherit the QA login')
  assert.match(body, /viewport: page\.viewportSize\(\) \?\? undefined/)
  assert.match(body, /createTask\(page\.request, \{ title, projectId: boardId, userId \}\)/)
  assert.match(body, /createShareLink\(page\.request, \{ taskId: created\.id, projectId: boardId \}\)/)
  assert.match(body, /finally \{\n {4}await guestContext\.close\(\)/)
  assert.match(body, /deleteTask\(page\.request, created\.id\)/, 'the disposable task is never deleted')
  assert.match(body, /guest\.on\('pageerror'/)
  assert.match(body, /Root page error\|must be used within/)
  assert.match(body, /guest\.goto\(withRealtime\(sharePath\)/)
  assert.match(body, /toHaveValue\(title, \{ timeout: 15_000 \}\)/)
  assert.match(body, /getByText\('Sign up or Login', \{ exact: true \}\)/)
  assert.match(body, /errorPageHeading\(guest\)/)
  assert.match(body, /expect\(crashes,[^\n]*\)\.toHaveLength\(0\)/)
  assert.doesNotMatch(body, /^\s*(\/\/|\/\*)/m, 'the test carries an explanatory comment')
})

test('the share test rides the post-deploy and nightly browser lanes', () => {
  const config = read('playwright.config.smoke.ts')
  const prodProjects = config.split('\n').filter((line) => line.includes('testMatch') && line.includes('prod'))
  assert.equal(prodProjects.length, 2, 'Desktop and Mobile must both keep running prod.spec.ts')
  assert.match(read('.github/workflows/prod-health.yml'), /npx playwright test -c playwright\.config\.smoke\.ts --project Desktop --project Mobile/)
  assert.match(read('.github/scripts/feature-map-live-daily.mjs'), /\{ file: 'e2e\/smoke\/prod\.spec\.ts', project: 'Desktop' \}/)
  assert.match(read('.github/workflows/ci-tests.yml'), /--project=Desktop e2e\/smoke\/prod\.spec\.ts/)
  assert.match(read('.github/workflows/ci-tests.yml'), /--project=Mobile e2e\/smoke\/prod\.spec\.ts/)
})

test('the task share feature map names the signed-out browser smoke', () => {
  const map = read('.claude/skills/verify-qa/reference/feature-map/task-share-links.md')
  assert.match(map, /e2e\/smoke\/prod\.spec\.ts/)
  assert.match(map, /open public task share signed out/)
})
