const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const React = require('react')
const { createRoot } = require('react-dom/client')
const { JSDOM } = require('jsdom')
const { createJiti } = require('jiti')
const { stubModule } = require('./helpers/loadModule.cjs')
const root = path.resolve(__dirname, '..')

test('URL searches always post the full operator query without duplicate requests', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://app.hypertask.ai/search?searchTerm=is:open' })
  const globals = ['window', 'document', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = globals.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)])
  global.window = dom.window
  global.document = dom.window.document
  global.HTMLElement = dom.window.HTMLElement
  global.IS_REACT_ACT_ENVIRONMENT = true
  const posts = []
  let reactRoot
  try {
    stubModule(t, 'src/lib/configs/search.config.ts', { searchConfig: { responseMessages: { default: '', fail: 'No results', error: 'Error' } } })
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
    stubModule(t, 'src/lib/constants/keyboard-handler.ts', { KeyCodes: {} })
    stubModule(t, 'src/lib/httpClient.ts', { postJsonWithResponse: async (_url, body) => { posts.push(body); return { status: 204 } } })
    stubModule(t, 'axios', { default: { post: async (_url, body) => { posts.push(body); return { status: 204 } } }, post: async (_url, body) => { posts.push(body); return { status: 204 } } })
    stubModule(t, 'next/navigation', { useRouter: () => ({ replace() {}, push() {} }) })
    stubModule(t, '@tanstack/react-query', { useQueryClient: () => ({ invalidateQueries() {} }) })
    const { useSearch } = createJiti(__filename, { alias: { '@': path.join(root, 'src') }, interopDefault: true })(path.join(root, 'src/hooks/Search/useSearch.ts'))
    const Search = ({ term }) => { useSearch(term); return null }
    reactRoot = createRoot(document.getElementById('root'))
    for (const term of ['is:open', 'Login is:open']) {
      await React.act(async () => { reactRoot.render(React.createElement(Search, { term })) })
      const count = posts.length
      assert.equal(posts.at(-1).searchQuery, term)
      await React.act(async () => { reactRoot.render(React.createElement(Search, { term })) })
      assert.equal(posts.length, count)
    }
  } finally {
    if (reactRoot) await React.act(async () => { reactRoot.unmount() })
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor)
      else delete global[name]
    }
    dom.window.close()
  }
})
