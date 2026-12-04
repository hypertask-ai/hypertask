const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const srcDir = path.resolve(__dirname, '..', 'src')
const SCRIPT_EXTENSIONS = new Set(['.js', '.jsx'])

function scriptFilesUnder(root) {
  const found = []
  const pending = [root]
  while (pending.length > 0) {
    const current = pending.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(full)
      else if (SCRIPT_EXTENSIONS.has(path.extname(entry.name))) found.push(path.relative(root, full))
    }
  }
  return found.sort()
}

test('src tree holds no .js or .jsx files', () => {
  assert.deepEqual(scriptFilesUnder(srcDir), [])
})
