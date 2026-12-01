import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise } from 'quickjs-emscripten-core'

export const CODE_MODE_LIMITS = Object.freeze({
  timeoutMs: 5000,
  maxCalls: 25,
  maxCodeLength: 16_384,
  maxJsonLength: 262_144,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 256 * 1024,
})

export async function executeCodeSandbox(
  code: string,
  call: (name: string, args: unknown, index: number) => Promise<unknown>,
): Promise<unknown> {
  if (code.length > CODE_MODE_LIMITS.maxCodeLength) throw new Error('Code Mode script is too long')
  const engine = await newQuickJSWASMModuleFromVariant(variant)
  const runtime = engine.newRuntime()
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
        const result = await call(name, args, index)
        if (!active || Date.now() >= deadline) return
        const text = JSON.stringify(result ?? null)
        if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode tool result is too large')
        const value = context.newString(text)
        try { promise.resolve(value) } finally { value.dispose() }
      } catch (error) {
        if (!active || Date.now() >= deadline) return
        const value = context.newError(error instanceof Error ? error.message : 'Code Mode tool call failed')
        try { promise.reject(value) } finally { value.dispose() }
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
    const setup = context.evalCode(`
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
        const hypertask = Object.freeze(Object.assign(Object.create(null), {
          call: Object.freeze(async (name, args = {}) => parse(await bridge(name, stringify(args))))
        }));
        Object.defineProperty(globalThis, 'hypertask', { value: hypertask, writable: false, configurable: false });
      })()
    `, 'mcp-code-mode-setup.js')
    if (setup.error) {
      setup.error.dispose()
      throw new Error('Code Mode runtime initialization failed')
    }
    setup.value.dispose()
    const evaluated = context.evalCode(`
      ((stringify) => {
        "use strict";
        return (async () => stringify((await (async () => {\n${code}\n})()) ?? null))();
      })(JSON.stringify)
    `, 'mcp-code-mode.js')
    if (evaluated.error) {
      evaluated.error.dispose()
      throw new Error('Code Mode script failed or exceeded its execution limits')
    }
    const result = evaluated.value
    try {
      while (true) {
        if (failure) throw failure
        if (Date.now() >= deadline) throw new Error('Code Mode execution timed out; check any in-flight writes before retrying')
        const jobs = runtime.executePendingJobs(1)
        if (jobs.error) {
          jobs.error.dispose()
          throw new Error('Code Mode script failed or exceeded its execution limits')
        }
        const state = context.getPromiseState(result)
        if (state.type === 'rejected') {
          try {
            const error = context.dump(state.error) as { message?: string } | null
            throw new Error(`Code Mode script failed: ${String(error?.message ?? 'execution limit or invalid script').slice(0, 600)}`)
          } finally { if (state.error.alive) state.error.dispose() }
        }
        if (state.type === 'fulfilled') {
          try {
            if (pending.size === 0) {
              const text = context.getString(state.value)
              if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode output is too large')
              return JSON.parse(text)
            }
          } finally { state.value.dispose() }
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
