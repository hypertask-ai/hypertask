const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loader, resetLoaderCache, loaderStats } = require('./htpr-6927-fixtures.cjs')

function freshFixtures(t) {
  resetLoaderCache()
  t.after(() => resetLoaderCache())
}

function writeModules(t, files) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-loader-cache-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), text)
  return path.join(directory, 'entry.ts')
}

test('separate loaders compile a file once and still run it separately', (t) => {
  freshFixtures(t)
  const file = 'src/lib/aiFeedback/input.ts'
  const first = loader({ './first': {} })(file)
  const compilesAfterFirst = loaderStats().compiles
  const second = loader({ './second': {} })(file)
  assert.equal(compilesAfterFirst, 1)
  assert.equal(loaderStats().compiles, 1)
  assert.notEqual(first, second)
  assert.notEqual(first.aiFeedbackSchema, second.aiFeedbackSchema)
})

test('separate loaders keep their own state, JSON and overrides', (t) => {
  freshFixtures(t)
  const entry = writeModules(t, {
    'entry.ts': "import settings from './settings.json'\nimport { label } from './dependency'\nlet count = 0\nexport const increment = () => ++count\nexport const data = settings\nexport const name = label\n",
    'dependency.ts': "export const label = 'real'\n",
    'settings.json': '{"items":["original"]}',
  })
  const real = loader()(entry)
  real.increment()
  real.data.items.push('changed')
  const stubbed = loader({ './dependency': { label: 'stub' } })(entry)
  const otherStub = loader({ './dependency': { label: 'other' } })(entry)
  const realAgain = loader()(entry)
  assert.deepEqual([real, stubbed, otherStub, realAgain].map((loaded) => loaded.name), ['real', 'stub', 'other', 'real'])
  assert.deepEqual([stubbed, otherStub, realAgain].map((loaded) => loaded.increment()), [1, 1, 1])
  assert.equal(real.increment(), 2)
  for (const loaded of [stubbed, otherStub, realAgain]) assert.deepEqual(loaded.data, { items: ['original'] })
  assert.equal(loaderStats().compiles, 2)
})

test('a cached missing import still names the file that asked for it', (t) => {
  freshFixtures(t)
  const entry = writeModules(t, { 'entry.ts': "import './missing'\n", 'other.ts': "import './missing'\n" })
  const other = path.join(path.dirname(entry), 'other.ts')
  for (const file of [entry, other]) {
    assert.throws(() => loader()(file), { message: `Missing module: ./missing from ${file}` })
  }
  assert.doesNotThrow(() => loader({ './missing': {} })(entry))
})

test('the before snapshot and the current file never share a compiled module', (t) => {
  freshFixtures(t)
  const file = 'src/lib/mcp-server/deferred-tools.ts'
  const current = loader()(file)
  const afterCurrent = loaderStats().compiles
  const before = loader({}, true)(file)
  const afterBefore = loaderStats().compiles
  assert.ok(afterBefore > afterCurrent)
  assert.notEqual(before.jsonSchemaFor.toString(), current.jsonSchemaFor.toString())
  assert.equal(loader()(file).jsonSchemaFor.toString(), current.jsonSchemaFor.toString())
  assert.equal(loader({}, true)(file).jsonSchemaFor.toString(), before.jsonSchemaFor.toString())
  assert.equal(loaderStats().compiles, afterBefore)
})
