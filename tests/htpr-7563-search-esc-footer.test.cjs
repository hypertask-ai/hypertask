const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const root = path.resolve(__dirname, '..')
const jiti = require('jiti')(__filename, { alias: { '@': path.join(root, 'src') }, cache: false, interopDefault: true })

const leavesFlag = 'htpr-6994-search-esc-leaves'

test('existing suggestion and tips footers match Escape for both esc-leaves modes in both layouts', async () => {
  const React = require('react')
  const { JSDOM } = require('jsdom')
  const { createJiti } = require('jiti')
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/search' })
  const previous = ['window', 'document', 'HTMLElement', 'navigator', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'].map((name) => [name, Object.getOwnPropertyDescriptor(global, name)])
  Object.assign(global, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
  dom.window.HTMLElement.prototype.scrollIntoView = () => {}
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  const stubs = []
  const stub = (file, exports) => {
    const filename = path.join(root, file)
    stubs.push([filename, require.cache[filename]])
    require.cache[filename] = { id: filename, filename, loaded: true, exports }
  }
  const flags = new Set()
  const setFlag = (key, enabled) => enabled ? flags.add(key) : flags.delete(key)
  global.fetch = async () => ({ ok: true, json: async () => ({ candidates: [] }) })
  let reactRoot
  try {
    stub('src/hooks/useFlag.tsx', { useFlag: (key) => flags.has(key) })
    stub('src/lib/contexts/mobileContext.tsx', { MobileViewContext: React.createContext(false) })
    stub('src/components/Common/UserAvatar.tsx', { default: () => null })
    stub('src/components/AI_CHAT/MentionListComp.tsx', { MentionListRows: () => null })
    const Component = createJiti(__filename, { alias: { '@': path.join(root, 'src') }, interopDefault: true, fsCache: false, jsx: { runtime: 'automatic' } })(path.join(root, 'src/app/search/SearchChipsInput.tsx')).default
    const Harness = ({ initial, layout }) => {
      const [value, onChange] = React.useState(initial)
      return React.createElement(Component, { value, onChange, onRun: () => {}, boardId: 7, layoutEnabled: layout, inputRef: React.useRef(null) })
    }
    reactRoot = require('react-dom/client').createRoot(document.getElementById('root'))
    let sequence = 0
    for (const layout of [false, true]) {
      for (const leaves of [false, true]) {
        setFlag(leavesFlag, leaves)
        for (const initial of ['', 'is:']) {
          const context = `layout=${layout}, leaves=${leaves}, query=${initial}`
          await React.act(async () => reactRoot.render(React.createElement(Harness, { key: sequence++, initial, layout })))
          const input = document.querySelector('[aria-label="Search tasks"]')
          await React.act(async () => input.focus())
          assert.equal(input.getAttribute('aria-expanded'), 'true', context)
          const escapeText = leaves ? 'Esc to go back' : 'Esc to close'
          const prefix = layout ? '↑ ↓' : initial ? 'Suggestions · ↑ ↓' : 'Search tips · ↑ ↓ or j/k'
          const expected = `${prefix} to move · Tab / Enter to accept · ${escapeText}`
          const footers = [...document.querySelectorAll('div')].filter((node) => node.textContent === expected && node.children.length === 0)
          assert.equal(footers.length, 1, context)
          assert.equal(document.body.textContent.includes(leaves ? 'Esc to close' : 'Esc to go back'), false, context)
          const event = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
          await React.act(async () => input.dispatchEvent(event))
          assert.equal(event.defaultPrevented, !leaves, context)
          assert.equal(input.getAttribute('aria-expanded'), String(leaves || (layout && !initial)), context)
          assert.equal(input.value, initial, context)
        }
      }
    }
  } finally {
    if (reactRoot) await React.act(async () => reactRoot.unmount())
    for (const [filename, prior] of stubs.reverse()) {
      if (prior === undefined) delete require.cache[filename]
      else require.cache[filename] = prior
    }
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor)
      else delete global[name]
    }
    dom.window.close()
  }
})
