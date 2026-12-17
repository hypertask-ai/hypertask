const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const React = require('react')
const { JSDOM } = require('jsdom')
const { loadModule } = require('./helpers/loadModule.cjs')
const root = path.resolve(__dirname, '..')

async function withSearch(t, config, check) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/search' })
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT', 'fetch']
    .map((key) => [key, Object.getOwnPropertyDescriptor(global, key)])
  Object.assign(global, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  dom.window.HTMLElement.prototype.scrollIntoView = () => {}
  const stubs = {}
  const source = (file, exports) => {
    const base = file.replace(/^src\//, '').replace(/\.tsx?$/, '').replace(/\/index$/, '')
    const keys = [`@/${base}`]
    if (file === 'src/app/search/search-autocomplete.css') keys.push('./search-autocomplete.css')
    if (file === 'src/hooks/MultiPages/useGetAllProjectsMinimal.ts') keys.push('../MultiPages/useGetAllProjectsMinimal')
    if (file === 'src/hooks/RecoilRoot/useHypertasksRecoilStates.ts') keys.push('../RecoilRoot/useHypertasksRecoilStates')
    if (file === 'src/hooks/Search/useSearchCache.ts') keys.push('./useSearchCache')
    for (const key of keys) stubs[key] = exports
  }
  if (config.storedHistory !== undefined) sessionStorage.setItem('htpr-6879-search-history', config.storedHistory)
  const flags = {}
  Object.assign(flags, config.flags)
  const requests = []
  const lookups = []
  const prompts = []
  const navigations = []
  let aiOpened = 0
  let state
  let reactRoot
  const cache = { history: config.history ?? [] }
  const people = config.people ?? [{ id: 77, name: 'Malcolm Stern', email: 'malstern@aol.com' }, { id: 78, name: 'Amal Smith', email: 'amal@example.test' }]
  global.fetch = async (url) => {
    const params = new URL(url, 'https://example.test').searchParams
    lookups.push(params)
    const operator = params.get('operator')
    const value = params.get('value').toLowerCase()
    let candidates = operator === 'from' || operator === 'commenter' || operator === 'assignee' ? people
      : operator === 'label' ? [{ id: 'bug', name: 'Bug', count: 3 }]
      : [{ id: 7, name: 'inne' }]
    candidates = candidates.filter((row) => row.name.toLowerCase().includes(value) || String(row.id) === value)
    const resolved = params.has('resolve') ? candidates.find((row) => String(row.id) === value)?.name : undefined
    return { ok: true, json: async () => ({ candidates, ...(resolved ? { resolved } : {}) }) }
  }
  try {
    source('src/utils/index.ts', { taskBaseUri: '/detail/' })
    source('src/utils/undoActions/helperFuncs.ts', { cn: (...values) => require('tailwind-merge').twMerge(require('clsx').clsx(values)) })
    source('src/hooks/useFlag.tsx', { useFlagLoaded: () => true, useFlagReady: () => true, useFlag: (key) => flags[key] ?? false })
    source('src/lib/contexts/deviceContext.tsx', { useDeviceContext: () => false })
    const allProjects = [{ id: 7, title: 'Product Board' }]
    source('src/hooks/MultiPages/useGetAllProjectsMinimal.ts', { useGetAllProjectsMinimal: () => ({ data: allProjects }) })
    source('src/hooks/RecoilRoot/useHypertasksRecoilStates.ts', { default: () => ({ toggleShowCommands() {} }) })
    const SearchTaskIndexAtom = {}
    source('src/lib/state.tsx', {
      useRecoilState: (atom) => [atom === SearchTaskIndexAtom ? 0 : { show: false }, () => {}],
      useSetRecoilState: () => (prompt) => prompts.push(prompt), useRecoilValue: () => false,
    })
    source('src/lib/contexts/mobileContext.tsx', { MobileViewContext: React.createContext(false) })
    source('src/components/ProviderGlobal/useGlobalUIState.ts', { useGlobalUIState: () => ({ openAIChatInterface() { aiOpened++ } }) })
    source('src/components/commands.tsx', { default: () => null })
    source('src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx', { default: () => null })
    source('src/styles/search.module.scss', { default: { links_modal: 'links_modal', list_container: 'list_container', links_list: 'links_list' } })
    source('src/app/search/search-autocomplete.css', {})
    source('src/store/index.ts', { inViewObjectAtom: {}, SearchTaskIndexAtom, showCommandsAtom: {}, tasksPlayListAtom: {}, aiChatPendingPromptAtom: {}, appShellRailAtom: {} })
    source('src/hooks/Search/useSearchCache.ts', { useGetSearchCache: () => ({ data: cache }) })
    source('src/lib/constants/index.ts', { default: { multipleKeys: {}, gThenKeyDelay: 500 } })
    source('src/lib/constants/APIRouteConstants.ts', { searchDocumentsRoute: '/api/search/document' })
    source('src/lib/constants/keyboard-handler.ts', { KeyCodes: { ARROW_DOWN: 40, ARROW_UP: 38, ENTER: 13, ESCAPE: 27, J: 74, K: 75, TAB: 9 } })
    const post = (_url, body) => new Promise((resolve) => requests.push({ body, resolve }))
    stubs.axios = { default: { post }, post }
    source('src/lib/httpClient.ts', { postJsonWithResponse: post })
    stubs['next/navigation'] = { useSearchParams: () => new URLSearchParams(dom.window.location.search), useRouter: () => ({ replace(url) { navigations.push(url) }, push() {}, back() { navigations.push('back') } }) }
    stubs['@tanstack/react-query'] = { useQueryClient: () => ({ invalidateQueries() {}, setQueryData(_key, data) { cache.history = data.history } }) }
    const { useSearch } = loadModule('src/hooks/Search/useSearch.ts', stubs)
    source('src/hooks/Search/useSearch.ts', { useSearch: (...args) => { state = useSearch(...args); return state } })
    const SearchComp = loadModule('src/app/search/SearchComp.tsx', stubs).default
    reactRoot = require('react-dom/client').createRoot(document.getElementById('root'))
    let counter = 0
    const render = async (query = config.query ?? '', reset = false) => React.act(async () => {
      if (reset) counter++
      reactRoot.render(React.createElement(SearchComp, { key: counter, _searchTerm: query, _includeArchived: false, currentUser: {} }))
    })
    await render()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const input = () => document.getElementById('search-input')
    const type = async (value) => React.act(async () => {
      input().focus()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input(), value)
      input().dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    const press = async (key, extra = {}) => React.act(async () => input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, keyCode: key === 'Escape' ? 27 : 0, bubbles: true, cancelable: true, ...extra })))
    const tick = async (ms = 1000) => React.act(async () => t.mock.timers.tick(ms))
    const complete = async (request = requests.at(-1), tasks = [{ taskId: 1, projectId: 7, projectTitle: 'Product Board', uniqueIndex: 1, taskTitle: 'Result', highlight: {} }]) => React.act(async () => request.resolve({ status: 200, data: { processedData: { All: tasks }, tabs: ['All'] } }))
    const capture = (name) => {
      if (process.env.SEARCH_ESC_EVIDENCE_DIR) fs.writeFileSync(path.join(process.env.SEARCH_ESC_EVIDENCE_DIR, `${name}.html`), document.getElementById('root').innerHTML)
    }
    const options = () => [...document.querySelectorAll('[role="option"]')]
    const selected = () => document.querySelector('[role="option"][aria-selected="true"]')
    await check({ input, type, press, tick, complete, options, selected, requests, lookups, prompts, navigations, flags, render, capture, state: () => state, aiOpened: () => aiOpened, dom })
  } finally {
    t.mock.timers.reset()
    if (reactRoot) await React.act(async () => reactRoot.unmount())
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(global, key, descriptor)
      else delete global[key]
    }
    dom.window.close()
  }
}

const headings = () => [...document.querySelectorAll('[data-search-layout] h2')].map((node) => node.textContent)

test('Escape leaves search from the box, an open suggestion list and a submitted search without rewriting the query', async (t) => {
  await withSearch(t, { history: ['other tab search'], storedHistory: '["previous search"]' }, async ({ type, press, complete, requests, navigations, input, state, render }) => {
    await type('first')
    await press('Enter')
    await complete()
    await render('first')
    assert.equal(input().value, 'first')
    const requestCount = requests.length
    const historyBefore = sessionStorage.getItem('htpr-6879-search-history')
    const navigationsBefore = navigations.length
    await press('Escape')
    assert.deepEqual(navigations.slice(navigationsBefore), ['back'], 'Escape leaves search with one browser Back')
    assert.equal(input().value, 'first', 'the query is left in place for the browser to navigate away from')
    assert.equal(state().inputValue, 'first')
    assert.equal(requests.length, requestCount, 'Escape never re-runs or restores another search')
    assert.equal(sessionStorage.getItem('htpr-6879-search-history'), historyBefore, 'tab history is untouched')

    await type('board:inn')
    assert.equal(input().getAttribute('aria-expanded'), 'true')
    const navigationsAfterDraft = navigations.length
    await press('Escape')
    assert.deepEqual(navigations.slice(navigationsAfterDraft), ['back'], 'an open suggestion list never swallows Escape')
    assert.equal(input().value, 'board:inn')
    assert.equal(requests.length, requestCount)
  })
})

test('clearing or submitting an empty draft never hides the in-flow recent searches and tips', async (t) => {
  await withSearch(t, {}, async ({ type, press, complete, state }) => {
    await type('login')
    await press('Enter')
    await complete()
    await type('')
    assert.deepEqual(headings(), ['Recent searches', 'Tips'])
    await state().updateSearchHistory('')
    assert.deepEqual(headings(), ['Recent searches', 'Tips'])
    await type('   ')
    assert.deepEqual(headings(), ['Recent searches', 'Tips'])
    assert.equal(document.getElementById('task_1'), null)
  })
})

test('board and in chips keep their icon, omit text hash and still accept hash picker and prefixed input', async (t) => {
  await withSearch(t, { history: ['in:#inne recent', 'board:#inne recent'] }, async ({ type, press, tick, input, requests, options, complete, render }) => {
    for (const row of options().slice(0, 2)) {
      assert.doesNotMatch(row.textContent, /#inne/)
      assert.match(row.textContent, /(?:in|board):inne/)
    }
    await type('#inn')
    await tick(180)
    assert.equal(input().getAttribute('aria-expanded'), 'true')
    assert.equal(options().at(-1).textContent, 'inne')
    await press('Tab')
    assert.equal(requests.at(-1).body.searchQuery, 'in:7')
    const chip = document.querySelector('[aria-label="Remove in:inne filter"]')
    assert.equal(chip.querySelector('span').textContent, 'in:inne')
    assert.ok(chip.querySelector('svg.lucide-hash'))
    await complete()
    await render('board:#inne typed')
    await complete()
    const typedChip = document.querySelector('[aria-label="Remove board:#inne filter"]')
    assert.equal(typedChip.querySelector('span').textContent, 'board:inne')
    assert.ok(typedChip.querySelector('svg.lucide-hash'))
    assert.equal(requests.at(-1).body.searchQuery, 'board:#inne typed')
  })
})

test('permanent label scope: independent scopes, counts and readable AI', async (t) => {
  await withSearch(t, { query: 'board:7 first' }, async ({ complete, type, tick, options, lookups, prompts }) => {
    await complete()
    assert.equal(document.querySelector('[aria-label^="Remove board:"] span').textContent, 'board:inne')
    await type('label:bu')
    await tick(180)
    assert.equal(lookups.filter((params) => params.get('operator') === 'label').at(-1).get('boards'), '7')
    assert.equal(options()[1].querySelector('.ml-auto')?.textContent ?? null, '3')
    const aiQuery = 'board:inne label:bu'
    assert.equal(options()[0].textContent, `Ask AI${aiQuery}`)
    await React.act(async () => options()[0].click())
    assert.deepEqual(prompts, [aiQuery])
  })
})

test('permanent commenter and label scope: independent chips and picker', async (t) => {
  const query = 'board:7 commenter:77 first'
  await withSearch(t, { query }, async ({ complete, type, tick, options, lookups }) => {
    await complete()
    assert.equal(document.querySelector('[aria-label^="Remove board:"] span').textContent, 'board:inne')
    const chip = document.querySelector('[aria-label^="Remove commenter:"]')
    assert.match(chip.textContent, /commenter:@Malcolm Stern/)
    await type('commenter:mal')
    await tick(180)
    assert.equal(lookups.some((params) => params.get('operator') === 'commenter'), true)
    assert.equal(options().some((row) => row.textContent.includes('malstern@aol.com')), true)
  })
})
