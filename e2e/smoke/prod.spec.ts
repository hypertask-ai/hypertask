import { test, expect, waitForAppReady } from './lib/appReady'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { errorPageHeading } from './lib/errorPage'
import { withRealtime } from './lib/realtime'
import { tieredId } from './lib/tier'
import { createShareLink, createTask, deleteTask } from './lib/api'
import { BOARD_DISPLAY_COOKIE, parseBoardDisplay } from '../../src/lib/firstScreen/boardDisplay'
import {
  CHOICES,
  GUIDE_PROMPT,
  ONBOARDING_FLAG,
  buildOnboardingWelcomeUrl,
  missingGettingStartedMarkers,
  shouldRunOnboardingDismissCheck,
} from './lib/onboardingSidebarSmoke'

const PREFLIGHT_FILE = path.join(__dirname, '.state', 'preflight.json')
const APPLICATION_FAILURE_FILE = path.join(__dirname, '.state', 'application-failure.json')
const LOGIN_PATH = '/login'
const BOARD_SWITCH_TIMEOUT = 15_000
const BOARD_SWITCH_CLICK_TIMEOUT = 3_000

const RUNNER_ERROR_MARKERS = [
  /net::ERR_/i,
  /\b(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/i,
  /browser (?:has been closed|disconnected)/i,
  /target page, context or browser has been closed/i,
  /Vercel bot-challenged/i,
  /smoke session (?:got HTTP|redirected)/i,
]

function markUnrunnable(reason: string) {
  writeFileSync(PREFLIGHT_FILE, JSON.stringify({ ok: false, reason }))
}

function preflightAllowsRollback(): boolean {
  try {
    return JSON.parse(readFileSync(PREFLIGHT_FILE, 'utf8')).ok === true
  } catch {
    return false
  }
}

function abortUnrunnable(reason: string): never {
  markUnrunnable(reason)
  const error = new Error(reason)
  error.name = 'UnrunnableSmokeError'
  throw error
}

function isUnrunnableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'UnrunnableSmokeError')) ||
    RUNNER_ERROR_MARKERS.some((marker) => marker.test(message))
}

test.afterEach(({ page }, testInfo) => {
  if (page.url().includes(LOGIN_PATH)) {
    markUnrunnable(`not tested: QA login missing/expired (redirected to ${LOGIN_PATH} during the view checks)`)
  } else if (testInfo.status === 'timedOut' || (testInfo.error && isUnrunnableError(testInfo.error))) {
    markUnrunnable(`browser runner failed during ${testInfo.title}`)
  } else if (testInfo.status === 'failed' && testInfo.retry === testInfo.project.retries && preflightAllowsRollback()) {
    writeFileSync(APPLICATION_FAILURE_FILE, JSON.stringify({ view: testInfo.title }))
  }
})

const scopeTitle = (title: string) => new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: · .+)?$`)

const VIEWS: Array<{
  name: string
  path: string | undefined
  requiresFixture?: boolean
  title?: string
  titlePattern?: RegExp
  notTitle?: RegExp
  selector: string
  attachedOnly?: boolean
}> = [
  { name: 'board list', path: '/all-tasks', title: 'All tasks', selector: '#users-list', attachedOnly: Boolean(process.env.BROWSER_SMOKE_PR) },
  { name: 'kanban board', path: process.env.SMOKE_BOARD_PATH, requiresFixture: true, titlePattern: /• Hypertask$/, notTitle: /^Hypertask$/, selector: '.kanban-column-title' },
  ...(process.env.BROWSER_SMOKE_PR ? [{ name: 'demo board', path: process.env.SMOKE_DEMO_BOARD_PATH, titlePattern: /• Hypertask$/, notTitle: /^Hypertask$/, selector: '.kanban-column-title' }] : []),
  { name: 'task detail', path: process.env.SMOKE_TASK_PATH, requiresFixture: true, titlePattern: / - Hypertask$/, notTitle: /undefined/, selector: '#title-input' },
  { name: 'inbox', path: '/inbox', titlePattern: /^Inbox/, selector: '[data-tutorial-inbox-loaded="true"]', attachedOnly: true },
  { name: 'calendar', path: '/calendar', title: 'Calender', selector: '[aria-label="Toggle boards and filters panel"], .mobile-calendar' },
  { name: 'AI search', path: '/search', title: 'Search', selector: '#search-input' },
  { name: 'settings', path: '/settings', title: 'Settings', selector: 'input[placeholder="Search settings"]' },
  { name: 'new-task modal', path: process.env.SMOKE_POSTDEPLOY === '1' ? `/new?board=${process.env.SMOKE_TASK_PATH?.match(/^\/detail\/project-(\d+)\//)?.[1]}` : '/new', title: 'New', selector: '#createTaskModal' },
]

test.describe('docked board scope', () => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'isolated PR fixtures only')
  test.use({ storageState: async ({}, applyState, info) => {
    const stateFile = process.env.BROWSER_SMOKE_STATE_FILE || 'e2e/smoke/.state/smoke-state.json'
    await applyState(path.join(path.dirname(stateFile), `board-scope-${info.project.name}-state.json`))
  } })

test('docked AI chat follows the viewed board and keeps hand picks board-local', { tag: ['@id:chat-follows-board'] }, async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === 'Mobile'
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  const stateFile = process.env.BROWSER_SMOKE_STATE_FILE || 'e2e/smoke/.state/smoke-state.json'
  const boards = z.array(z.object({ path: z.string(), id: z.number().int().positive(), title: z.string() })).length(2)
    .parse(JSON.parse(readFileSync(path.join(path.dirname(stateFile), 'board-scope-fixture.json'), 'utf8')))
  const [a, b] = boards
  for (const board of boards) expect(Number(new URL(board.path, 'http://localhost').searchParams.get('id'))).toBe(board.id)
  expect(a.id).toBeGreaterThan(0)
  expect(b.id).toBeGreaterThan(0)
  expect(a.id).not.toBe(b.id)
  await page.addInitScript((boardId) => {
    const saved = JSON.parse(localStorage.getItem('recoil-persist') || '{}')
    localStorage.setItem('recoil-persist', JSON.stringify({ ...saved, dockedChatScope: boardId }))
  }, b.id)
  const sidebar = page.getByTestId('ai-sidebar')
  const chip = sidebar.locator('[data-ai-chat-scope]:visible > button').first()
  const renderedBoard = (board: typeof a) =>
    page.locator(`[data-board-id="${board.id}"][data-board-tasks-hydrated="true"]`)
  const openChat = async () => {
    if (await sidebar.isVisible()) return
    await page.getByRole('button', { name: 'Open AI chat', exact: true }).click()
    await expect(sidebar).toBeVisible()
  }
  const assertScope = async (board: typeof a) => {
    await expect(renderedBoard(board)).toBeAttached({ timeout: BOARD_SWITCH_TIMEOUT })
    await expect(page.locator('.kanban-column-title').first()).toBeVisible()
    await page.locator('[data-ai-chat-ready="true"]').waitFor({ state: 'attached' })
    await openChat()
    await expect(sidebar).toBeVisible()
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAttribute('title', scopeTitle(board.title))
    await expect(chip).toContainText(board.title)
  }
  const switchedTo = (board: typeof a) => (url: URL) =>
    url.pathname === '/project' && url.searchParams.get('id') === String(board.id)
  const clickBoardEntry = async (board: typeof a) => {
    if (mobile) {
      if (await sidebar.isVisible()) await page.getByRole('button', { name: 'Close AI chat', exact: true }).click()
      await expect(sidebar).toBeHidden()
      await page.getByRole('button', { name: 'Switch board', exact: true }).click()
      await page.locator(`#mobile-board-option-${board.id}`).click()
      return
    }
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
    const entry = page.locator(`#project-${board.id}:visible`)
    if (!(await entry.count())) {
      await page.keyboard.press('Control+b')
      await expect(entry).toBeVisible({ timeout: 5_000 })
    }
    await entry.click({ timeout: 5_000 })
  }
  const switchBoard = async (board: typeof a) => {
    await expect(async () => {
      await clickBoardEntry(board)
      await expect(page).toHaveURL(switchedTo(board), { timeout: BOARD_SWITCH_CLICK_TIMEOUT })
    }, 'the board entry click never landed on the board it asked for').toPass({
      timeout: BOARD_SWITCH_TIMEOUT,
      intervals: [500],
    })
    await expect(renderedBoard(board), 'the switch did not render the board the rail asked for').toBeAttached({ timeout: BOARD_SWITCH_TIMEOUT })
    await expect(page).toHaveTitle(`${board.title} • Hypertask`, { timeout: BOARD_SWITCH_TIMEOUT })
    await expect(page.locator('[id^="task-"]').filter({ hasText: `${board.title} fixture` }).first()).toBeVisible({ timeout: BOARD_SWITCH_TIMEOUT })
  }
  await page.goto(withRealtime(a.path), { waitUntil: 'load' })
  await assertScope(a)
  let documentRequests = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests++
  })
  await switchBoard(b)
  await assertScope(b)
  await chip.click()
  await page.locator('#option-picker').getByText(a.title, { exact: true }).click()
  await expect(chip).toHaveAttribute('title', scopeTitle(a.title))
  await expect(chip).toContainText(a.title)
  await switchBoard(a)
  await assertScope(a)
  await switchBoard(b)
  await assertScope(b)
  expect(documentRequests, 'board switches must preserve client state rather than reload it').toBe(0)
})
})

for (const mode of ['sidebar', 'floating'] as const) {
test(`AI chat ${mode} opens by button, shortcut and fullscreen exit`, { tag: [`@id:chat-${mode}-surfaces`] }, async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === 'Mobile'
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  const boardPath = process.env.SMOKE_BOARD_PATH || '/my-tasks'
  if (mode === 'floating') {
    await page.route('**/api/flags', async route => {
      const response = await route.fetch()
      const body = await response.json()
      Object.assign(body.flags, { 'htpr-8334-multi-chat-windows': false })
      await route.fulfill({ response, json: body })
    })
  }
  const autoOpenOff = { aiChatOpenNewTickets: false, aiChatOpenTickets: false, aiChatOpenBoards: false }
  await page.route('**/api/app-shell/bootstrap', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.slices?.preferences?.data) Object.assign(body.slices.preferences.data, autoOpenOff)
    await route.fulfill({ response, json: body })
  })
  await page.route('**/api/users/preferences', async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    if (body.settings) Object.assign(body.settings, autoOpenOff)
    await route.fulfill({ response, json: body })
  })
  await page.addInitScript(sidebar => {
    const saved = JSON.parse(localStorage.getItem('recoil-persist') || '{}')
    localStorage.setItem('recoil-persist', JSON.stringify({ ...saved, isAiChatSidebarMode: sidebar, aiChatPinned: false, aiChatAutoOpenSuppressed: true, aiChatAutoOpenPreferences: {} }))
  }, mode === 'sidebar')
  const panel = mode === 'sidebar' ? page.getByTestId('ai-sidebar') : page.locator('.chatwindow')
  const composer = panel.locator('[contenteditable="true"]')
  const closeChat = async () => {
    if (!mobile && mode === 'sidebar') {
      await panel.locator('button:has(svg.lucide-chevron-right)').click()
      return
    }
    if (!mobile) await panel.locator('button:has(svg.lucide-minus)').click()
    await page.getByRole('button', { name: 'Close AI chat', exact: true }).last().click()
  }
  await page.goto(boardPath, { waitUntil: 'load' })
  await page.locator('[data-ai-chat-ready="true"]').waitFor({ state: 'attached' })
  if (await panel.isVisible()) await closeChat()
  await page.getByRole('button', { name: 'Open AI chat', exact: true }).click()
  await expect(panel).toBeVisible()
  await expect(composer).toBeVisible()
  if (mode === 'floating' && !mobile) {
    const originalTheme = await page.locator('html').evaluate(html => ({ className: html.className, theme: html.getAttribute('data-theme') }))
    for (const theme of ['porcelain', 'amoled']) {
      await page.locator('html').evaluate((html, name) => {
        html.classList.remove('porcelain', 'amoled')
        html.classList.add(name)
        html.setAttribute('data-theme', name)
      }, theme)
      await expect(panel, `${theme} standalone chat corners`).toHaveCSS('border-radius', '4px')
    }
    await page.locator('html').evaluate((html, original) => {
      html.setAttribute('class', original.className)
      if (original.theme === null) html.removeAttribute('data-theme')
      else html.setAttribute('data-theme', original.theme)
    }, originalTheme)
  }
  await closeChat()
  await expect(panel).toBeHidden()
  await page.keyboard.press('Control+q')
  await expect(panel).toBeVisible()
  await expect(composer).toBeVisible()
  await page.goto(`/chat?return_to=${encodeURIComponent(boardPath)}`, { waitUntil: 'load' })
  const exit = page.getByRole('button', { name: 'Exit full-screen AI chat', exact: true })
  await expect(exit).toBeVisible()
  await expect(page.locator('main [contenteditable="true"]')).toBeVisible()
  await exit.click()
  await expect(page).toHaveURL(url => `${url.pathname}${url.search}` === boardPath)
  await expect(panel).toBeVisible()
  await expect(composer).toBeVisible()
  await closeChat()
  await expect(panel).toBeHidden()
})
}

test('multi-chat window has four 4px corners', { tag: ['@id:multi-chat-window-corners'] }, async ({ page }, testInfo) => {
  test.skip(!process.env.BROWSER_SMOKE_PR || testInfo.project.name !== 'Desktop', 'isolated desktop PR fixture only')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route('**/api/flags', async route => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, flags: { ...body.flags, 'htpr-8334-multi-chat-windows': true } } })
  })
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('recoil-persist') || '{}')
    localStorage.setItem('recoil-persist', JSON.stringify({ ...saved, isAiChatSidebarMode: false, aiChatPinned: false, aiChatAutoOpenSuppressed: true, aiChatAutoOpenPreferences: {} }))
  })
  await page.goto(withRealtime(process.env.SMOKE_BOARD_PATH!), { waitUntil: 'load' })
  await page.locator('[data-ai-chat-ready="true"]').waitFor({ state: 'attached' })
  await page.getByRole('button', { name: 'Open AI chat', exact: true }).click()
  const composer = page.locator('.chatwindow:visible, [data-testid="ai-sidebar"]:visible').locator('[contenteditable="true"]').first()
  await expect(composer).toBeVisible()
  await composer.focus()
  await page.keyboard.press('Control+Shift+o')
  const frame = page.getByRole('dialog', { name: 'AI chat window' })
  await expect(frame).toBeVisible()
  for (const corner of ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius']) {
    await expect(frame).toHaveCSS(corner, '4px')
  }
  const title = frame.locator('button[aria-controls="ai-chat-session-history"]')
  const suggestions = frame.locator('button.bg-kanban-active-cardbg')
  await expect(title).toBeVisible()
  for (const theme of ['porcelain', 'amoled']) {
    await page.evaluate((name) => {
      document.cookie = `theme=${name}; path=/`
      document.documentElement.removeAttribute('data-theme')
    }, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(title, `${theme} multi-chat title corners`).toHaveCSS('border-radius', '4px')
    await expect.poll(() => suggestions.count(), { message: `${theme} multi-chat suggestions` }).toBeGreaterThan(0)
    const count = await suggestions.count()
    for (let i = 0; i < count; i++) {
      await expect(suggestions.nth(i), `${theme} multi-chat suggestion ${i} corners`).toHaveCSS('border-radius', '4px')
    }
  }
})

test('seeded board card opens a ticket and stays open', { tag: ['@id:board-card-click'] }, async ({ page }, testInfo) => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'isolated PR fixtures only')
  const fixture = JSON.parse(readFileSync(path.join(__dirname, '.state', 'card-fixture.json'), 'utf8')) as {
    taskId: number; title: string; description: string; detailPath: string; flags: Record<string, boolean>
  }
  await page.setViewportSize(testInfo.project.name === 'Mobile'
    ? { width: 390, height: 844 }
    : { width: 1440, height: 900 })
  await page.route('**/api/pages/list?*', () => {})
  const flagsResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/flags' && response.ok())
  await page.goto(withRealtime(process.env.SMOKE_BOARD_PATH!), { waitUntil: 'load' })
  const { flags } = await (await flagsResponse).json() as { flags: Record<string, boolean> }
  for (const [key, enabled] of Object.entries(fixture.flags)) {
    expect(flags[key] === true, `seeded flag ${key} must match the production mode`).toBe(enabled)
  }
  const card = page.locator(`#task-${fixture.taskId} a[href="${fixture.detailPath}"]`)
  await expect(card).toContainText(fixture.title)
  await expect(card).toBeVisible()
  let documentRequests = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests++
  })
  await card.click()
  await expect(page).toHaveURL((url) => url.pathname === fixture.detailPath, { timeout: 10_000 })
  const title = page.locator('#title-input')
  const description = page.getByText(fixture.description, { exact: true })
  await expect(title, 'card click must reveal the ticket title').toBeVisible({ timeout: 10_000 })
  await expect(title).toHaveValue(fixture.title)
  await expect(description, 'card click must reveal the ticket description').toBeVisible()
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    expect(new URL(page.url()).pathname, 'ticket must stay on its detail route').toBe(fixture.detailPath)
    expect(await title.isVisible(), 'ticket title disappeared after opening').toBe(true)
    expect(await title.inputValue()).toBe(fixture.title)
    expect(await description.isVisible(), 'ticket description disappeared after opening').toBe(true)
    expect(documentRequests, 'card click must not reload the document').toBe(0)
    await page.waitForTimeout(Math.min(100, Math.max(0, deadline - Date.now())))
  }
  expect(new URL(page.url()).pathname).toBe(fixture.detailPath)
  expect(await title.isVisible()).toBe(true)
  expect(await title.inputValue()).toBe(fixture.title)
  expect(await description.isVisible()).toBe(true)
  expect(documentRequests, 'card click must not reload the document').toBe(0)
})

test('leaving a ticket returns to the board it was opened from after a board switch', { tag: ['@id:ticket-back-board'] }, async ({ page }, testInfo) => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'isolated PR fixtures only')
  const mobile = testInfo.project.name === 'Mobile'
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  const fixture = z.object({ taskId: z.number(), detailPath: z.string() })
    .parse(JSON.parse(readFileSync(path.join(__dirname, '.state', 'card-fixture.json'), 'utf8')))
  const boardId = fixture.detailPath.match(/^\/detail\/project-(\d+)\//)![1]
  const board = page.locator(`[data-board-id="${boardId}"][data-board-tasks-hydrated="true"]`)
  const onBoard = (url: URL) => url.pathname === '/project' && url.searchParams.get('id') === boardId
  let boardPageFetches = 0
  page.on('request', (request) => {
    const headers = request.headers()
    if (headers.rsc && !headers['next-router-prefetch'] && !headers['next-router-segment-prefetch'] && onBoard(new URL(request.url()))) boardPageFetches++
  })
  await expect(async () => {
    await page.goto(withRealtime(process.env.SMOKE_DEMO_BOARD_PATH!), { waitUntil: 'load' })
    await expect(page.locator('.kanban-column-title').first()).toBeVisible()
    boardPageFetches = 0
    if (mobile) {
      await page.getByRole('button', { name: 'Switch board', exact: true }).click({ timeout: BOARD_SWITCH_CLICK_TIMEOUT })
      await page.locator(`#mobile-board-option-${boardId}`).click({ timeout: BOARD_SWITCH_CLICK_TIMEOUT })
    } else {
      const entry = page.locator(`#project-${boardId}:visible`).first()
      if (!(await entry.count())) await page.keyboard.press('Control+b')
      await entry.click({ timeout: BOARD_SWITCH_CLICK_TIMEOUT })
    }
    await expect(page).toHaveURL(onBoard, { timeout: BOARD_SWITCH_CLICK_TIMEOUT })
    await expect(board).toBeAttached()
    expect(boardPageFetches, 'the switch must stay in the browser, or this check proves nothing').toBe(0)
  }).toPass({ timeout: 25_000 })
  const card = page.locator(`#task-${fixture.taskId} a[href="${fixture.detailPath}"]`)
  await expect(card).toBeVisible()
  const heading = await page.locator('#kanban-page-container h1').textContent()
  const view = new URL(page.url()).searchParams.get('view') ?? 'default'
  await card.click()
  await expect(page).toHaveURL((url) => url.pathname === fixture.detailPath)
  await expect(page.locator('#title-input')).toBeVisible({ timeout: 10_000 })
  if (mobile) await page.goBack()
  else await expect(async () => {
    if (new URL(page.url()).pathname === fixture.detailPath) {
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
      await page.keyboard.press('Escape')
    }
    await expect(page).toHaveURL((url) => url.pathname === '/project', { timeout: 2_000 })
  }).toPass({ timeout: 10_000 })
  await expect(page).toHaveURL((url) => url.pathname === '/project', { timeout: 10_000 })
  await expect(page.locator('.kanban-column-title').first()).toBeVisible({ timeout: 10_000 })
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const url = new URL(page.url())
    expect(onBoard(url), `left the ticket for ${url.pathname}${url.search}`).toBe(true)
    expect(url.searchParams.get('view') ?? 'default').toBe(view)
    await page.waitForTimeout(100)
  }
  await expect(board).toBeAttached()
  await expect(page.locator('#kanban-page-container h1')).toHaveText(heading!)
  const previousBoard = (await page.context().cookies()).find((cookie) => cookie.name === 'previousBoard')
  expect(decodeURIComponent(previousBoard?.value ?? '')).toMatch(new RegExp(`^project-${boardId}\\|`))
})

test('chat opener waits for hydration before accepting its first click', { tag: ['@id:chat-open-hydration'] }, async ({ page }) => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'isolated PR fixtures only')
  const flags = await (await page.request.get('/api/flags')).json()
  expect(flags.flags['htpr-8038-chat-opener-ready']).toBe(true)
  await page.goto(withRealtime(process.env.SMOKE_BOARD_PATH!), { waitUntil: 'load' })
  await page.locator('[data-ai-chat-ready="true"]').waitFor({ state: 'attached' })
  const opener = page.getByRole('button', { name: 'Open AI chat', exact: true })
  const user = await (await page.request.get('/api/users/getById')).json()
  await expect.poll(async () => (await page.context().cookies()).some(cookie => cookie.name === BOARD_DISPLAY_COOKIE)).toBe(true)
  const cookie = (await page.context().cookies()).find(cookie => cookie.name === BOARD_DISPLAY_COOKIE)
  if (!cookie) throw new Error('Missing warm-user display cookie')
  const display = parseBoardDisplay(decodeURIComponent(cookie.value), Number(user.id), { desktopChat: true })
  if (!display) throw new Error('Invalid warm-user display cookie')
  await page.context().addCookies([{ ...cookie, value: encodeURIComponent(JSON.stringify({ ...display,
    board: { ...display.board, openChat: false, chatSuppressed: true, chatPinned: false },
  })) }])
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('recoil-persist') || '{}')
    localStorage.setItem('recoil-persist', JSON.stringify({ ...saved,
      aiChatAutoOpenSuppressed: true, aiChatPinned: false, openAiChatByDefault: false,
    }))
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return
      const button = event.target.closest('button')
      if (!button || (button.getAttribute('aria-label') !== 'Open AI chat' && button.textContent?.trim() !== 'AI')) return
      const key = Reflect.ownKeys(button).find(key => String(key).startsWith('__reactProps$'))
      const props = key ? Reflect.get(button, key) : undefined
      document.documentElement.dataset.chatOpenerClicks = String(Number(document.documentElement.dataset.chatOpenerClicks ?? '0') + 1)
      document.documentElement.dataset.chatOpenerHandler = String(typeof props?.onClick === 'function')
      document.documentElement.dataset.chatOpenerRoute = location.pathname + location.search
    }, true)
  })
  const bootstrap = Promise.withResolvers<void>()
  await page.route('**/_next/static/**', async route => {
    if (route.request().resourceType() === 'script') await bootstrap.promise
    await route.continue()
  })
  try {
    await page.goto(withRealtime(process.env.SMOKE_BOARD_PATH!), { waitUntil: 'commit' })
    await expect(opener).toBeVisible({ timeout: 15_000 })
    await expect(opener).toBeDisabled()
    await expect(opener).toHaveAttribute('aria-busy', 'true')
    const clicked = opener.click()
    bootstrap.resolve()
    await clicked
    const click = await page.evaluate(() => ({ count: document.documentElement.dataset.chatOpenerClicks, handler: document.documentElement.dataset.chatOpenerHandler }))
    expect(click).toEqual({ count: '1', handler: 'true' })
    const scope = page.getByTestId('ai-sidebar').locator('[data-ai-chat-scope]:visible > button').first()
    await expect(scope).toBeVisible()
    await scope.click()
    await expect(page.locator('#option-picker')).toBeVisible()
  } finally {
    bootstrap.resolve()
    if (!page.isClosed()) {
      const startup = await page.evaluate(() => ({ route: location.pathname + location.search,
        clickRoute: document.documentElement.dataset.chatOpenerRoute,
        clicks: document.documentElement.dataset.chatOpenerClicks,
        handler: document.documentElement.dataset.chatOpenerHandler,
        sidebar: document.querySelector('[data-testid="ai-sidebar"]') !== null,
      })).catch(() => null)
      console.log('[chat opener startup]', JSON.stringify(startup))
    }
  }
})

test('error-screen check catches real error pages and ignores quoted error text', { tag: ['@id:error-page-detector'] }, async ({ page }) => {
  const screens = [
    '<h1>500</h1><h2>Internal Server Error.</h2>',
    '<h2>Application error: a client-side exception has occurred (see the browser console for more information).</h2>',
    '<h1>Something went wrong</h1><p>Try again</p>',
  ]
  for (const html of screens) {
    await page.setContent(html)
    expect(await errorPageHeading(page), html).toBeDefined()
  }

  await page.setContent('<h1>All Tasks</h1><h2>Fix the Get announcements 500</h2><p>Last error came back as an HTML page titled "500: Internal Server Error" instead of data.</p>')
  expect(await errorPageHeading(page)).toBeUndefined()
})

test('open public task share signed out', { tag: ['@id:public-task-share'] }, async ({ page, browser }, testInfo) => {
  const boardId = Number(new URL(process.env.SMOKE_BOARD_PATH!, 'http://localhost').searchParams.get('id'))
  expect(boardId, 'SMOKE_BOARD_PATH carries no board id').toBeGreaterThan(0)
  const userId = z.object({ id: z.number().int().positive() }).parse(await (await page.request.get('/api/users/getById')).json()).id
  const title = `Public share ${testInfo.project.name} ${Date.now()}`
  const created = await createTask(page.request, { title, projectId: boardId, userId })
  const guestContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: page.viewportSize() ?? undefined,
  })
  try {
    const sharePath = await createShareLink(page.request, { taskId: created.id, projectId: boardId })
    const guest = await guestContext.newPage()
    const crashes: string[] = []
    guest.on('pageerror', (error) => crashes.push(`pageerror: ${error.message}`))
    guest.on('console', (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      if (/Root page error|must be used within/.test(text)) crashes.push(`console: ${text}`)
    })

    const response = await guest.goto(withRealtime(sharePath), { waitUntil: 'load' })
    expect(response?.status(), `signed-out share answered HTTP ${response?.status()}`).toBeLessThan(400)
    await waitForAppReady(guest)
    await expect(guest.locator('#title-input'), 'signed-out share did not render the shared task title').toHaveValue(title, { timeout: 15_000 })
    await expect(guest.getByText('Sign up or Login', { exact: true }), 'signed-out share lost its sign-up action').toBeVisible({ timeout: 15_000 })
    expect(await errorPageHeading(guest), 'signed-out share rendered an error page').toBeUndefined()
    expect(crashes, `signed-out share crashed: ${crashes[0] ?? 'no detail'}`).toHaveLength(0)
  } finally {
    await guestContext.close()
    await deleteTask(page.request, created.id).catch((error) => {
      console.warn(`[public-share] cleanup could not delete task ${created.id}: ${error instanceof Error ? error.message : error}`)
    })
  }
})

test('agent onboarding lifecycle creates a clean-room agent, joins a board, refuses a nested agent and deletes it', { tag: ['@id:agent-onboarding-lifecycle'] }, async ({ request, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'Desktop', 'one clean-room API pass per run')
  const boardId = Number(new URL(process.env.SMOKE_BOARD_PATH!, 'http://localhost').searchParams.get('id'))
  expect(boardId, 'SMOKE_BOARD_PATH carries no board id').toBeGreaterThan(0)
  const flagsResponse = await request.get('/api/flags')
  expect(flagsResponse.status(), 'the signed-in smoke user could not read its effective flags').toBe(200)
  const { flags } = (await flagsResponse.json()) as { flags: Record<string, boolean> }
  const selfJoinEnabled = flags['htpr-10265-agent-self-join'] === true
  const created = await request.post('/api/mcp/admin/agents', {
    data: { display_name: `smoke-agent-${Date.now()}`, project_ids: [boardId], role: 'write' },
  })
  const createdText = await created.text()
  expect(created.status(), `agent create answered ${created.status()}: ${createdText.slice(0, 300)}`).toBe(201)
  const { agent, token } = JSON.parse(createdText) as { agent: { id: string }; token: string }
  const cleanRoom = (path: string, init: RequestInit = {}) =>
    fetch(new URL(path, baseURL), { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
  try {
    const hello = await cleanRoom('/api/mcp/hello')
    expect(hello.status, 'the clean-room agent could not say hello').toBe(200)
    expect(((await hello.json()) as { agent?: { id: string } }).agent?.id).toBe(agent.id)
    const nested = await cleanRoom('/api/mcp/admin/agents', {
      method: 'POST',
      body: JSON.stringify({ display_name: 'nested-agent', project_ids: [boardId] }),
    })
    const nestedBody = await nested.json() as { error?: string; command?: string; recoveryUrl?: string }
    expect(nested.status, 'an agent token created another agent').toBe(403)
    expect(nestedBody.error).toBe('Agents cannot create other agents')
    expect(nestedBody.command).toBe('hypertask login --name "<agent-name>"')
    expect(nestedBody.recoveryUrl).toBe('https://app.hypertask.ai/agents')
    const joined = await cleanRoom(`/api/mcp/projects/${boardId}/members`, {
      method: 'POST',
      body: JSON.stringify({ userToAdd: agent.id }),
    })
    const joinedText = await joined.text()
    if (selfJoinEnabled) {
      expect(joined.status, `self-join is on for this user but answered ${joined.status}: ${joinedText.slice(0, 300)}`).toBe(200)
      expect((JSON.parse(joinedText) as { success?: boolean }).success).toBe(true)
    } else {
      expect(joined.status, `self-join is off for this user but answered ${joined.status}: ${joinedText.slice(0, 300)}`).toBe(403)
    }
  } finally {
    const deleted = await request.delete(`/api/agents/${agent.id}`)
    expect.soft(deleted.status(), `cleanup left throwaway agent ${agent.id} behind`).toBe(200)
  }
})

function isBotChallenge(response: import('@playwright/test').Response | null): boolean {
  return response?.headers()['x-vercel-mitigated'] === 'challenge'
}

for (const view of VIEWS) {
  const idTag = `@id:${tieredId(`view-${view.name.replace(/\s+/g, '-')}`)}`
  test(`${view.name} loads`, { tag: [idTag] }, async ({ page }, testInfo) => {
    test.skip(view.requiresFixture === true && !view.path, `no seeded fixture (${view.name} not opened)`)

    const pageErrors: Error[] = []
    const realtimeSubscriptions = new Set<string>()
    page.on('pageerror', (err) => pageErrors.push(err))
    if (process.env.BROWSER_SMOKE_PR) {
      page.on('websocket', (socket) => {
        if (new URL(socket.url()).host !== '127.0.0.1:6001') return
        socket.on('framereceived', ({ payload }) => {
          try {
            const frame = JSON.parse(String(payload)) as { event?: string; channel?: string }
            if (frame.event === 'pusher_internal:subscription_succeeded' && frame.channel) {
              realtimeSubscriptions.add(frame.channel)
            }
          } catch {
          }
        })
      })
    }
    let loads = 0
    const boardFetches = new Map<string, number>()
    let lastBoardFetchAt = 0
    if (process.env.BROWSER_SMOKE_PR) {
      page.on('load', () => { loads++ })
      page.on('request', (request) => {
        if (loads === 0) return
        const pathname = new URL(request.url()).pathname
        if (pathname === '/api/projects/getAll' || pathname === '/api/projects/boardTasks') {
          boardFetches.set(pathname, (boardFetches.get(pathname) ?? 0) + 1)
          lastBoardFetchAt = Date.now()
        }
      })
    }

    let response
    try {
      response = await page.goto(withRealtime(view.path!), { waitUntil: 'load' })
    } catch (err) {
      if (isUnrunnableError(err)) {
        markUnrunnable(`navigation infrastructure failed on ${view.path}`)
      }
      throw err
    }

    const loadedAt = Date.now()
    if (isBotChallenge(response)) {
      abortUnrunnable(`Vercel bot-challenged the runner IP on ${view.path}`)
    }

    if (response && (response.status() === 401 || response.status() === 403)) {
      abortUnrunnable(`not tested: QA login missing/expired (HTTP ${response.status()} on ${view.path})`)
    }
    if (page.url().includes(LOGIN_PATH)) {
      abortUnrunnable(`not tested: QA login missing/expired (redirected to ${LOGIN_PATH} on ${view.path})`)
    }

    expect(response, `no response for ${view.path}`).toBeTruthy()
    expect(response!.status(), `${view.path} returned ${response!.status()}`).toBeLessThan(400)

    await expect
      .poll(
        async () => (await page.locator('body').innerText()).trim().length,
        { timeout: 15_000 },
      )
      .toBeGreaterThan(30)
    await expect(page.locator('text=/^loading/i')).toHaveCount(0, { timeout: 15_000 })

    const target = page.locator(view.selector).first()
    if (view.attachedOnly) {
      await expect(target, `${view.path} missing "${view.selector}"`).toBeAttached({ timeout: 15_000 })
    } else {
      await expect(target, `${view.path} missing "${view.selector}"`).toBeVisible({ timeout: 15_000 })
    }

    if (process.env.BROWSER_SMOKE_PR && (view.name === 'kanban board' || view.name === 'demo board')) {
      const projectId = new URL(view.path!, 'http://127.0.0.1').searchParams.get('id')
      expect(projectId, `${view.name} has no project id`).toBeTruthy()
      await expect
        .poll(
          () => realtimeSubscriptions.has(`private-project-${projectId}`),
          { message: `${view.name} did not subscribe to local realtime`, timeout: 15_000 },
        )
        .toBe(true)
    }

    expect(page.url(), `${view.path} redirected to ${page.url()}`).not.toContain(LOGIN_PATH)

    if (view.title) {
      await expect(page, `${view.path} has the expected title`).toHaveTitle(view.title, { timeout: 15_000 })
    }
    if (view.titlePattern) {
      await expect(page, `${view.path} has the expected title pattern`).toHaveTitle(view.titlePattern, { timeout: 15_000 })
    }
    if (view.notTitle) {
      await expect(page, `${view.path} has no fallback title`).not.toHaveTitle(view.notTitle, { timeout: 15_000 })
    }

    expect(await errorPageHeading(page), `${view.path} rendered an error page`).toBeUndefined()

    if (process.env.BROWSER_SMOKE_PR) {
      if (view.name === 'kanban board' || view.name === 'demo board') {
        const columns = page.locator('.kanban-column-title')
        await expect
          .poll(
            () => lastBoardFetchAt === 0 ? 1_000 : Date.now() - lastBoardFetchAt,
            { message: `${view.name} bootstrap requests did not settle`, timeout: 15_000 },
          )
          .toBeGreaterThanOrEqual(1_000)
        const initialColumnCount = await columns.count()
        expect(initialColumnCount, `${view.name} has no columns`).toBeGreaterThan(0)
        boardFetches.clear()
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline) {
          expect(await columns.count(), `${view.name} lost board columns`).toBeGreaterThanOrEqual(initialColumnCount)
          expect(await columns.first().isVisible(), `${view.name} hid board columns`).toBe(true)
          await page.waitForTimeout(Math.min(250, Math.max(0, deadline - Date.now())))
        }
        for (const [pathname, requests] of boardFetches) {
          expect(requests, `${view.name} requested ${pathname} ${requests} times after load`).toBeLessThanOrEqual(1)
        }
      } else {
        await page.waitForTimeout(Math.max(0, 30_000 - (Date.now() - loadedAt)))
      }
      expect(loads, `${view.name} loaded ${loads} times`).toBeLessThanOrEqual(1)
    }
    if (process.env.SMOKE_POSTDEPLOY === '1' && view.name === 'kanban board') {
      const taskPath = process.env.SMOKE_TASK_PATH!
      const link = page.locator(`[id^="task-"] a[href="${taskPath}"]`).first()
      await expect(link, 'configured QA ticket card is missing from the real board').toBeVisible()
      const cardTitle = (await link.locator('p.whitespace-pre-line').innerText()).trim()
      expect(cardTitle, 'QA card has no title').not.toBe('')
      let reloads = 0
      page.on('load', () => { reloads++ })
      await link.click()
      const titleInput = page.locator('#title-input')
      await expect(titleInput).toBeVisible({ timeout: 15_000 })
      await expect(titleInput).toHaveValue(cardTitle)
      await expect(page.locator('#description-input')).toBeAttached({ timeout: 15_000 })
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        expect(new URL(page.url()).pathname, 'card opened the wrong ticket or returned to the board').toBe(taskPath)
        expect(await titleInput.isVisible(), 'clicked ticket disappeared').toBe(true)
        expect(await titleInput.inputValue(), 'clicked ticket changed').toBe(cardTitle)
        expect(await page.locator('#description-input').count(), 'ticket body disappeared').toBeGreaterThan(0)
        expect(reloads, 'card navigation reloaded the page').toBe(0)
        await page.waitForTimeout(250)
      }
      console.log(`${testInfo.project.name}: QA board card opened ${taskPath} and stayed open for 10 seconds without reload`)
    }
    expect(pageErrors, `${view.path} threw a page error: ${pageErrors[0]?.message}`).toHaveLength(0)
  })
}

test.describe('Pages fixtures', () => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'isolated PR fixtures only')
  test.use({ storageState: async ({}, applyState, info) => {
    const stateFile = process.env.BROWSER_SMOKE_STATE_FILE || 'e2e/smoke/.state/smoke-state.json'
    await applyState(path.join(path.dirname(stateFile), `pages-${info.project.name}-state.json`))
  } })

test('Pages list creates a document, links a ticket, persists, unlinks and separates archived pages', async ({ page }, testInfo) => {
  test.skip(!process.env.BROWSER_SMOKE_PR, 'Writes only to disposable PR fixtures')
  const stateFile = process.env.BROWSER_SMOKE_STATE_FILE || 'e2e/smoke/.state/smoke-state.json'
  const fixture = JSON.parse(readFileSync(path.join(path.dirname(stateFile), 'card-fixture.json'), 'utf8'))
  const pageFixture = fixture.pages[testInfo.project.name]
  const boardId = pageFixture.projectId
  const title = `Pages smoke ${testInfo.project.name} ${Date.now()}`
  await page.goto(withRealtime(`/project?id=${boardId}&surface=board`))
  await page.goto(withRealtime(`/pages?project_id=${boardId}`))
  await expect(page.getByRole('main', { name: 'Pages', exact: true })).toBeVisible()
  await page.keyboard.press('Control+k')
  const commandInput = page.getByPlaceholder(/Type a command or search/)
  await expect(commandInput).toHaveCount(1)
  await commandInput.fill('New page')
  await page.getByRole('dialog').getByText('New page', { exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toBeVisible()
  const publicId = new URL(page.url()).pathname.split('/').pop()!
  console.log(`[pages] created ${publicId}`)
  try {
    const created = await page.request.get(`/api/pages/${publicId}`)
    expect((await created.json()).page.projectId).toBe(boardId)
    await page.getByRole('textbox', { name: 'Page title', exact: true }).fill(title)
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue(title)
    await expect(page.getByRole('button', { name: 'Back to Pages', exact: true })).toBeVisible()
    console.log('[pages] title saved and reloaded')
    const linked = await page.request.post(`/api/pages/${publicId}/links`, { data: { task_id: pageFixture.taskId } })
    expect(linked.ok()).toBe(true)
    await page.reload()
    await expect(page.getByText('Linked tickets (1)', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Back to task', exact: true })).toBeVisible()
    console.log('[pages] ticket linked')
    await page.getByRole('textbox', { name: 'Page title', exact: true }).fill(`${title} pending`)
    await page.getByRole('region', { name: 'Linked tickets', exact: true }).getByRole('link').click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(pageFixture.detailPath)
    await page.goto(`/page/${publicId}`)
    await expect(page.getByRole('textbox', { name: 'Page title', exact: true })).toHaveValue(`${title} pending`)
    await page.getByRole('textbox', { name: 'Page title', exact: true }).fill(title)
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^Unlink / }).click()
    await expect(page.getByText('Linked tickets (0)', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Back to Pages', exact: true })).toBeVisible()
    console.log('[pages] pending save persisted and ticket unlinked')
    await page.goto(pageFixture.detailPath)
    await expect(page.locator('#title-input')).toBeVisible({ timeout: 15_000 })
    const linkPageCommand = page.getByRole('dialog').getByText('Link page', { exact: true })
    const pagePicker = page.locator('#option-picker input')
    for (let attempt = 1; ; attempt++) {
      await page.keyboard.press('Control+k')
      await page.getByPlaceholder(/Type a command or search/).fill('Link page')
      await linkPageCommand.click()
      try {
        await expect(pagePicker, 'the Link page command did not open the chooser').toBeVisible({ timeout: 3_000 })
        break
      } catch (error) {
        if (attempt === 5) throw error
      }
    }
    await page.locator('#option-picker input').fill(title)
    await page.locator('#option-picker').getByText(title, { exact: true }).click()
    await expect(page.locator(`a[href="/page/${publicId}"]`)).toBeVisible()
    const unlinked = await page.request.delete(`/api/pages/${publicId}/links`, { data: { task_id: pageFixture.taskId } })
    expect(unlinked.ok()).toBe(true)
    await page.goto(`/page/${publicId}`)
    await page.getByRole('button', { name: 'Back to Pages', exact: true }).click()
    await page.getByRole('textbox', { name: 'Search pages' }).fill(title)
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
    console.log('[pages] task-context Link page and list search verified')
    const archived = await page.request.post(`/api/pages/${publicId}/archive`)
    expect(archived.ok()).toBe(true)
    await page.reload()
    await page.getByRole('textbox', { name: 'Search pages' }).fill(title)
    await expect(page.getByText('No pages found.', { exact: true })).toBeVisible()
    await page.getByRole('tab', { name: /^Archived pages/ }).click()
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
  } catch (error) {
    console.error(`[pages] failed on ${page.url()}: ${error}`)
    console.error(`[pages] dialog text: ${(await page.getByRole('dialog').allInnerTexts().catch(() => [])).join(' | ').slice(0, 600)}`)
    throw error
  } finally {
    await page.request.post(`/api/pages/${publicId}/archive`, { timeout: 5000 }).catch(() => {})
  }
})

})

test('column heading stays above scrolled cards', { tag: ['@id:kanban-sticky-header'] }, async ({ page }, testInfo) => {
  test.skip(!process.env.BROWSER_SMOKE_PR || testInfo.project.name !== 'Desktop', 'isolated desktop PR fixture only')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(withRealtime(process.env.SMOKE_BOARD_PATH!), { waitUntil: 'load' })
  const column = page.locator('[data-title]').filter({ has: page.locator('.kanban-task-card') }).first()
  await expect(column.locator('.kanban-task-card').first()).toBeVisible()
  const heading = column.locator('.task-detail-heading-tag')
  await expect(heading).toHaveAttribute('data-sticky-header-fix', '')
  const result = await column.evaluate(async element => {
    const title = element.querySelector<HTMLElement>('.kanban-column-title')!
    const card = element.querySelector<HTMLElement>('.kanban-task-card')!
    element.style.maxHeight = '75px'
    element.scrollTop = card.getBoundingClientRect().top - title.getBoundingClientRect().top + 5
    await new Promise(requestAnimationFrame)
    const rect = title.getBoundingClientRect()
    const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return {
      scrolled: element.scrollTop > 0,
      cardOverlaps: stack.some(item => item === card || card.contains(item)),
      titleOnTop: title.contains(stack[0]),
    }
  })
  expect(result.scrolled).toBe(true)
  expect(result.cardOverlaps).toBe(true)
  expect(result.titleOnTop).toBe(true)
})

test('public agent getting-started guide returns plain text', async ({ request }) => {
  const res = await request.get('/getting-started.md')
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('text/plain')
  const body = await res.text()
  expect(missingGettingStartedMarkers(body)).toEqual([])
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
  await page.goto(buildOnboardingWelcomeUrl(boardPath), { waitUntil: 'load' })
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
  if (shouldRunOnboardingDismissCheck(process.env)) {
    await page.route(/\/api\/users\/ai-connection-status\?mode=overlay$/, (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 200, json: { ok: true } }) : route.continue(),
    )
    await page.goto(buildOnboardingWelcomeUrl(boardPath), { waitUntil: 'load' })
    await expect(page.getByText(GUIDE_PROMPT)).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Just let me look around', exact: true }).click()
    await expect(page.getByText(GUIDE_PROMPT)).toBeHidden()
  }
})
