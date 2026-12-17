const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const React = require('react')
const { JSDOM } = require('jsdom')
const { createJiti } = require('jiti')
const { stubModule } = require('./helpers/loadModule.cjs')
const root = path.resolve(__dirname, '..')

test('URL searches preserve operators and chip keyboard ownership', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://app.hypertask.ai/search?searchTerm=is:open' })
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = globals.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)])
  global.window = dom.window
  global.document = dom.window.document
  Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
  global.HTMLElement = dom.window.HTMLElement
  global.localStorage = dom.window.localStorage
  global.sessionStorage = dom.window.sessionStorage
  global.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  let resultMode = false
  let pickerOpen = false
  let searchState
  const posts = []
  let backs = 0
  let reactRoot
  try {
    stubModule(t, 'src/lib/configs/search.config.ts', { searchConfig: { responseMessages: { default: '', fail: 'No results', error: 'Error' }, elementIds: { input: { id: 'search-input' }, history: { id: 'search-history' } }, handleKeyDown: { classNamesToReturnFrom: [] } } })
    stubModule(t, 'src/hooks/useFlag.tsx', { useFlagReady: () => true, useFlag: () => false })
    stubModule(t, 'src/lib/contexts/deviceContext.tsx', { useDeviceContext: () => false })
    const allProjects = [{ id: 7, title: 'Visible' }]
    stubModule(t, 'src/hooks/MultiPages/useGetAllProjectsMinimal.ts', { useGetAllProjectsMinimal: () => ({ data: allProjects }) })
    stubModule(t, 'src/hooks/RecoilRoot/useHypertasksRecoilStates.ts', { default: () => ({ toggleShowCommands: () => {} }) })
    stubModule(t, 'src/lib/state.tsx', { useRecoilState: () => [{ show: false }, () => {}] })
    stubModule(t, 'src/store/index.ts', { inViewObjectAtom: {}, SearchTaskIndexAtom: {}, showCommandsAtom: {}, tasksPlayListAtom: {} })
    stubModule(t, 'src/hooks/Search/useSearchCache.ts', { useGetSearchCache: () => ({ data: { history: [] } }) })
    stubModule(t, 'src/lib/constants/index.ts', { default: { multipleKeys: {}, gThenKeyDelay: 500 } })
    stubModule(t, 'src/lib/constants/APIRouteConstants.ts', { searchDocumentsRoute: '/api/search/document' })
    stubModule(t, 'src/lib/constants/keyboard-handler.ts', { KeyCodes: { ARROW_DOWN: 40, ARROW_UP: 38, ESCAPE: 27 } })
    const post = async (_url, body) => {
      posts.push(body)
      return resultMode ? { status: 200, data: { processedData: { All: [
        { taskId: 1, projectId: 7, taskTitle: 'One' }, { taskId: 2, projectId: 7, taskTitle: 'Two' },
      ] }, tabs: ['All'] } } : { status: 204 }
    }
    stubModule(t, 'axios', { default: { post }, post })
    stubModule(t, 'src/lib/httpClient.ts', { postJsonWithResponse: post })
    stubModule(t, 'next/navigation', { useRouter: () => ({ replace() {}, push() {}, back() { backs++ } }) })
    stubModule(t, '@tanstack/react-query', { useQueryClient: () => ({ invalidateQueries() {}, setQueryData() {} }) })
    const { useSearch } = createJiti(__filename, { alias: { '@': path.join(root, 'src') }, interopDefault: true })(path.join(root, 'src/hooks/Search/useSearch.ts'))
    const Search = ({ term }) => {
      searchState = useSearch(term)
      return React.createElement('input', { id: 'search-input', ref: searchState.tasksInputRef, 'aria-expanded': String(pickerOpen) })
    }
    const { createRoot } = require('react-dom/client')
    reactRoot = createRoot(document.getElementById('root'))
    for (const term of ['is:open', 'Login is:open']) {
      await React.act(async () => { reactRoot.render(React.createElement(Search, { term })) })
      const count = posts.length
      assert.equal(posts.at(-1).searchQuery, term)
      await React.act(async () => { reactRoot.render(React.createElement(Search, { term })) })
      assert.equal(posts.length, count)
    }
    resultMode = true
    await React.act(async () => { reactRoot.render(React.createElement(Search, { term: 'login' })) })
    assert.equal(searchState.typedTasks.length, 2)
    assert.equal(searchState.selectedIndex, 0)
    const input = document.getElementById('search-input')
    const down = () => input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }))
    input.focus()
    await React.act(async () => { down() })
    assert.equal(searchState.selectedIndex, 1, 'closed picker lets ArrowDown navigate results')
    pickerOpen = true
    await React.act(async () => { reactRoot.render(React.createElement(Search, { term: 'login' })) })
    await React.act(async () => { searchState.setSelectedIndex(0); input.focus() })
    await React.act(async () => { down() })
    assert.equal(searchState.selectedIndex, 0, 'open picker owns ArrowDown')
    await t.test('Escape leaves search with browser Back instead of dismissing an open picker or tab history', async () => {
      const escape = () => input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }))
      await React.act(async () => searchState.setInputValue('from:val'))
      await React.act(async () => escape())
      assert.equal(backs, 1, 'Escape leaves search even while the picker is open')
      assert.equal(searchState.inputValue, 'from:val', 'the draft is left untouched before navigation')
      pickerOpen = false
      await React.act(async () => reactRoot.render(React.createElement(Search, { term: 'login' })))
      await React.act(async () => escape())
      assert.equal(backs, 2, 'Escape always uses browser Back')
    })
  } finally {
    if (reactRoot) await React.act(async () => { reactRoot.unmount() })
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor)
      else delete global[name]
    }
    dom.window.close()
  }
})
