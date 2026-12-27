import { AsyncLocalStorage } from 'node:async_hooks'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise } from 'quickjs-emscripten-core'

export const CODE_MODE_LIMITS = Object.freeze({
  timeoutMs: 5000,
  guestCpuMs: 250,
  maxConcurrent: 8,
  maxScriptsPerCaller: 2,
  maxParallelReads: 4,
  maxCalls: 25,
  maxCodeLength: 16_384,
  maxJsonLength: 262_144,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 256 * 1024,
})

let cachedModulePromise: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined

function getQuickJsModule() {
  cachedModulePromise ??= newQuickJSWASMModuleFromVariant(variant).catch((error: unknown) => {
    cachedModulePromise = undefined
    throw error
  })
  return cachedModulePromise
}

export const FLUENT_CLIENT = `((call) => {
  const toolProxy = (tool) => new Proxy({}, {
    get: (_, action) => typeof action !== 'string' || action === 'then' || action === 'toJSON'
      ? undefined
      : (input = {}, options) => call(tool, { ...options, action, input }),
  })
  const client = Object.freeze(Object.assign(Object.create(null), { call: Object.freeze(call) }))
  return new Proxy(client, {
    get: (target, name) => typeof name !== 'string' || name in target ? target[name] : toolProxy('hypertask_' + name),
  })
})`

export const guestSource = (code: string) => `
      (() => {
        "use strict";
        const bridge = globalThis.__call;
        delete globalThis.__call;
        const stringify = JSON.stringify;
        const parse = JSON.parse;
        for (const fn of [function () {}, async function () {}, function* () {}, async function* () {}]) {
          Object.defineProperty(Object.getPrototypeOf(fn), 'constructor', { value: undefined });
        }
        for (const name of ['eval', 'Function']) {
          Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
        }
        Object.setPrototypeOf(globalThis, null);
        const hypertask = ${FLUENT_CLIENT}(async (name, args = {}) => parse(await bridge(name, stringify(args))));
        Object.defineProperty(globalThis, 'hypertask', { value: hypertask, writable: false, configurable: false });
      })();
      ((stringify) => {
        "use strict";
        return (async () => stringify((await (async () => {\n${code}\n})()) ?? null))();
      })(JSON.stringify)
    `

export async function executeCodeSandbox(code: string, call: (name: string, args: unknown, index: number) => Promise<unknown>): Promise<unknown> {
  if (code.length > CODE_MODE_LIMITS.maxCodeLength) throw new Error('Code Mode script is too long')
  const runInCallerContext = AsyncLocalStorage.snapshot()
  const runtime = (await getQuickJsModule()).newRuntime()
  runtime.setMemoryLimit(CODE_MODE_LIMITS.memoryBytes)
  runtime.setMaxStackSize(CODE_MODE_LIMITS.stackBytes)
  const deadline = Date.now() + CODE_MODE_LIMITS.timeoutMs
  let active = true
  runtime.setInterruptHandler(() => !active || Date.now() >= deadline)
  const context = runtime.newContext()
  const deferred = new Set<QuickJSDeferredPromise>()
  const pending = new Set<Promise<void>>()
  let calls = 0
  let failure: Error | undefined
  let queue = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<void>((resolve) => { timer = setTimeout(resolve, CODE_MODE_LIMITS.timeoutMs) })
  const bridge = context.newFunction('call', (nameHandle, argsHandle) => {
    if (!active || Date.now() >= deadline) throw new Error('Code Mode execution timed out')
    if (++calls > CODE_MODE_LIMITS.maxCalls) throw new Error('Code Mode tool call limit exceeded')
    if (context.typeof(nameHandle) !== 'string' || context.typeof(argsHandle) !== 'string') {
      throw new Error('Code Mode calls require a tool name and JSON arguments')
    }
    const name = context.getString(nameHandle)
    const json = context.getString(argsHandle)
    if (json.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode arguments are too large')
    const args: unknown = JSON.parse(json)
    const index = calls
    const promise = context.newPromise()
    deferred.add(promise)
    const operation = queue.then(async () => {
      if (!active || Date.now() >= deadline) return
      try {
        const result = await runInCallerContext(call, name, args, index)
        if (!active || Date.now() >= deadline) return
        const text = JSON.stringify(result ?? null)
        if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode tool result is too large')
        context.newString(text).consume((value) => promise.resolve(value))
      } catch (error) {
        if (!active || Date.now() >= deadline) return
        context.newError(error instanceof Error ? error.message : 'Code Mode tool call failed').consume((value) => promise.reject(value))
      }
    }).catch(() => { failure = new Error('Code Mode execution limits exceeded') })
    queue = operation
    pending.add(operation)
    void operation.finally(() => pending.delete(operation))
    return promise.handle
  })
  context.setProp(context.global, '__call', bridge)
  bridge.dispose()
  try {
    const result = context.unwrapResult(context.evalCode(guestSource(code), 'mcp-code-mode.js'))
    try {
      while (true) {
        if (failure) throw failure
        if (Date.now() >= deadline) throw new Error('Code Mode execution timed out; check any in-flight writes before retrying')
        context.unwrapResult(runtime.executePendingJobs(1))
        const state = context.getPromiseState(result)
        if (state.type === 'rejected') context.unwrapResult(state)
        if (state.type === 'fulfilled') {
          const text = state.value.consume((value) => pending.size === 0 ? context.getString(value) : undefined)
          if (text !== undefined) {
            if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode output is too large')
            return JSON.parse(text)
          }
        }
        if (!runtime.hasPendingJob()) await Promise.race([...pending, expired])
      }
    } finally { if (result.alive) result.dispose() }
  } finally {
    active = false
    clearTimeout(timer)
    for (const promise of deferred) promise.dispose()
    context.dispose()
    runtime.dispose()
  }
}
