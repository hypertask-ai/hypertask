const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const snapshots = require('./fixtures/mcp-6927/catalog-baseline.json')

const compiledCache = new Map()
const resolveCache = new Map()
const jsonTextCache = new Map()
const stats = { compiles: 0 }

function compile(filename, before) {
  const key = `${before ? '1' : '0'}:${filename}`
  const cached = compiledCache.get(key)
  if (cached) return cached
  stats.compiles += 1
  const relative = path.relative(root, filename)
  const source = before && snapshots[relative] ? snapshots[relative] : fs.readFileSync(filename, 'utf8')
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true } }).outputText
  const factory = new Function('require', 'module', 'exports', javascript)
  compiledCache.set(key, factory)
  return factory
}

function resetLoaderCache() {
  compiledCache.clear()
  resolveCache.clear()
  jsonTextCache.clear()
  stats.compiles = 0
}

function loaderStats() {
  return { compiles: stats.compiles, compiledKeys: compiledCache.size }
}

function probe(directory, name) {
  const resolved = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) :
    name.startsWith('src/') || name.startsWith('scripts/') ? path.join(root, name) : path.resolve(directory, name)
  if (fs.existsSync(`${resolved}.ts`)) return { kind: 'module', target: `${resolved}.ts` }
  if (fs.existsSync(path.join(resolved, 'index.ts'))) return { kind: 'module', target: path.join(resolved, 'index.ts') }
  if (resolved.endsWith('.json') && fs.existsSync(resolved)) return { kind: 'json', target: resolved }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return { kind: 'module', target: resolved }
  return null
}

function resolveImport(filename, name) {
  const directory = path.dirname(filename)
  const key = `${directory}\0${name}`
  if (!resolveCache.has(key)) resolveCache.set(key, probe(directory, name))
  return resolveCache.get(key)
}

function readJson(filename) {
  if (!jsonTextCache.has(filename)) jsonTextCache.set(filename, fs.readFileSync(filename, 'utf8'))
  return JSON.parse(jsonTextCache.get(filename))
}

function loader(overrides = {}, before = false) {
  const cache = new Map()
  function load(file) {
    const filename = path.resolve(root, file)
    if (filename in overrides) return overrides[filename]
    if (file in overrides) return overrides[file]
    if (cache.has(filename)) return cache.get(filename).exports
    const factory = compile(filename, before)
    const loaded = { exports: {} }
    cache.set(filename, loaded)
    factory((name) => {
      if (name in overrides) return overrides[name];
      if (!name.startsWith('.') && !name.startsWith('@/') && !name.startsWith('src/') && !name.startsWith('scripts/') && !path.isAbsolute(name)) return require(name)
      const found = resolveImport(filename, name)
      if (!found) throw new Error(`Missing module: ${name} from ${filename}`)
      return found.kind === 'json' ? readJson(found.target) : load(found.target)
    }, loaded, loaded.exports)
    return loaded.exports
  }
  return load
}

function sample(schema) {
  if (schema.const !== undefined) return schema.const
  if (schema.default !== undefined) return schema.default
  if (schema.enum) return schema.enum[0]
  if (schema.anyOf || schema.oneOf) return sample((schema.anyOf ?? schema.oneOf)[0])
  if (schema.type === 'object') {
    const input = Object.fromEntries((schema.required ?? []).map((key) => [key, sample(schema.properties[key])]))
    const fields = schema.properties ?? {}
    if (fields.ticket_number && !input.task_id && !input.unique_index) input.ticket_number = fields.ticket_number.type === 'array' ? ['HTPR-1234'] : 'HTPR-1234'
    if (fields.page_id && !input.id) input.page_id = sample(fields.page_id)
    if (fields.revoke_all) input.revoke_all = true
    if (fields.task_identifier) input.task_identifier = 'HTPR-1234'
    if (fields.task) input.task = 'HTPR-1234'
    if (fields.userId && fields.blockerCommentId) input.userId = sample(fields.userId)
    if (fields.minutes) input.minutes = 25
    if (fields.filename && fields.content_type) { input.content_type = 'text/plain'; input.data = 'Rml4dHVyZQ==' }
    return input
  }
  if (schema.type === 'array') return Array.from({ length: Math.max(schema.minItems ?? 1, 1) }, () => sample(schema.items))
  if (schema.type === 'integer' || schema.type === 'number') return Math.max(schema.minimum ?? 1, 1)
  if (schema.type === 'boolean') return false
  if (schema.format === 'email') return 'fixture@example.com'
  if (schema.format === 'uri') return 'https://example.com/source'
  if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000001'
  return 'Fixture'
}
function instantRetryQuiet() {
  const retry = loader()('src/lib/aiFeedback/retryQuiet.ts')
  return { ...retry, deferFailure: (key, file, windowMs = 0) => retry.deferFailure(key, file, windowMs) }
}

module.exports = { root, loader, sample, resetLoaderCache, loaderStats, instantRetryQuiet }
