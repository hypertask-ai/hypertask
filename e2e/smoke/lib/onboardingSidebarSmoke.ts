import { expect, test } from '../lib/appReady'

const ONBOARDING_FLAG = 'htpr-10417-sidebar-onboarding'
const GUIDE_PROMPT = 'Your board is live. How do you want to start?'
const CHOICES = ['Connect my coding agent', 'Build a board for my project', 'Just let me look around']
const GETTING_STARTED_MARKERS = ['# Hypertask Agent Getting Started', 'hypertask status', 'hypertask login', 'read-only']

export function registerOnboardingSidebarSmoke() {
  test('public agent getting-started guide returns plain text', async ({ request }) => {
    const res = await request.get('/getting-started.md')
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toContain('text/plain')
    const body = await res.text()
    for (const marker of GETTING_STARTED_MARKERS) expect(body).toContain(marker)
  })

  test('Variant A HyperAI onboarding sidebar opens without blocking popup', async ({ page, request }, testInfo) => {
    test.skip(!process.env.SMOKE_BOARD_PATH, 'SMOKE_BOARD_PATH is required for the onboarding sidebar smoke')
    const flagsResponse = await request.get('/api/flags')
    expect(flagsResponse.status()).toBe(200)
    const flags = ((await flagsResponse.json()) as { flags?: Record<string, boolean> }).flags ?? {}
    if (flags[ONBOARDING_FLAG] !== true) {
      test.skip(!process.env.BROWSER_SMOKE_PR, `${ONBOARDING_FLAG} is not enabled for the smoke session`)
      await page.route('**/api/flags*', (route) => route.fulfill({ json: { flags: { ...flags, [ONBOARDING_FLAG]: true } } }))
    }
    const boardPath = process.env.SMOKE_BOARD_PATH!
    await page.goto(`${boardPath}${boardPath.includes('?') ? '&' : '?'}welcome_ai=1`, { waitUntil: 'load' })
    await expect(page.getByText(GUIDE_PROMPT)).toBeVisible({ timeout: 20_000 })
    expect(await page.locator('.modal.show').count()).toBe(0)
    for (const choice of CHOICES) {
      await expect(page.getByRole('button', { name: choice, exact: true })).toBeVisible()
    }
    if (testInfo.project.name === 'Mobile') {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    }
    await page.getByRole('button', { name: 'Build a board for my project', exact: true }).click()
    await expect(page.getByText('What are you working on? Pick one or type below.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Build a SaaS MVP', exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Back to choices/ }).click()
    await page.getByRole('button', { name: 'Connect my coding agent', exact: true }).click()
    await expect(page.getByText(/One-prompt setup|Agent connected/)).toBeVisible()
    if (process.env.BROWSER_SMOKE_PR && process.env.SMOKE_POSTDEPLOY !== '1') {
      await page.route(/\/api\/users\/ai-connection-status\?mode=overlay$/, (route) =>
        route.request().method() === 'POST' ? route.fulfill({ status: 200, json: { ok: true } }) : route.continue(),
      )
      await page.goto(`${boardPath}${boardPath.includes('?') ? '&' : '?'}welcome_ai=1`, { waitUntil: 'load' })
      await expect(page.getByText(GUIDE_PROMPT)).toBeVisible({ timeout: 20_000 })
      await page.getByRole('button', { name: 'Just let me look around', exact: true }).click()
      await expect(page.getByText(GUIDE_PROMPT)).toBeHidden()
    }
  })
}
