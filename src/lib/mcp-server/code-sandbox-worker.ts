import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten-core'
import type { CODE_MODE_LIMITS } from './code-sandbox'

const MAX_LOG_LENGTH = 4096

type CallReply = { index: number; text: string; error?: string; receipt?: string }

function scriptErrorMessage(error: unknown, firstLine: number, lastLine: number): string {
  if (!(error instanceof Error)) return 'Code Mode script failed'
  const lines = [...(error.stack ?? '').matchAll(/mcp-code-mode\.js:(\d+)/g)].map((match) => Number(match[1]))
  const line = lines.find((candidate) => candidate >= firstLine && (candidate <= lastLine || error.name === 'SyntaxError'))
  const named = ['Error', 'QuickJSUnwrapError'].includes(error.name) ? error.message : `${error.name}: ${error.message}`
  return line === undefined ? named : `${named} (line ${Math.min(line, lastLine) - firstLine + 1})`
}

async function start(port: MessagePort, { source, limits, firstLine, lastLine }: { source: string; limits: typeof CODE_MODE_LIMITS; firstLine: number; lastLine: number }) {
  const runtime = (await newQuickJSWASMModuleFromVariant(variant)).newRuntime()
  runtime.setMemoryLimit(limits.memoryBytes)
  runtime.setMaxStackSize(limits.stackBytes)
  const context = runtime.newContext()
  const pending = new Map<number, QuickJSDeferredPromise>()
  let calls = 0
  let settled = 0
  let result: QuickJSHandle
  let logged = 0
  const parse = context.getProp(context.global, 'JSON').consume((json) => context.getProp(json, 'parse'))
  const printable = (handle: QuickJSHandle): string => {
    try {
      const copy = handle.dup()
      const value: unknown = context.dump(copy)
      if (copy.alive) copy.dispose()
      return typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
    } catch { return '[unprintable]' }
  }
  const log = context.newFunction('log', (...handles) => {
    if (logged >= MAX_LOG_LENGTH) return
    const text = handles.map(printable).join(' ').slice(0, MAX_LOG_LENGTH - logged)
    logged += text.length + 1
    port.postMessage({ type: 'log', text })
  })
  const guestConsole = context.newObject()
  for (const level of ['log', 'info', 'warn', 'error']) context.setProp(guestConsole, level, log)
  context.setProp(context.global, 'console', guestConsole)
  const bridge = context.newFunction('call', (nameHandle, argsHandle) => {
    if (++calls > limits.maxCalls) throw new Error('Code Mode tool call limit exceeded')
    if (context.typeof(nameHandle) !== 'string' || context.typeof(argsHandle) !== 'string') {
      throw new Error('Code Mode calls require a tool name and JSON arguments')
    }
    const name = context.getString(nameHandle)
    const json = context.getString(argsHandle)
    if (json.length > limits.maxJsonLength) throw new Error(`Code Mode arguments are too large: ${json.length} characters, limit ${limits.maxJsonLength}`)
    const promise = context.newPromise()
    pending.set(calls, promise)
    port.postMessage({ type: 'call', index: calls, name, args: JSON.parse(json) })
    return promise.handle
  })
  context.setProp(context.global, '__call', bridge)
  bridge.dispose()
  const advance = (step: () => void) => {
    try {
      step()
      context.unwrapResult(runtime.executePendingJobs())
      const state = context.getPromiseState(result)
      if (state.type === 'rejected') context.unwrapResult(state)
      if (state.type !== 'fulfilled' || settled < pending.size) return
      const text = context.getString(state.value)
      if (text.length > limits.maxJsonLength) throw new Error(`Code Mode output is too large: ${text.length} characters, limit ${limits.maxJsonLength}`)
      port.postMessage({ type: 'result', text })
    } catch (error) {
      port.postMessage({ type: 'error', message: scriptErrorMessage(error, firstLine, lastLine) })
    }
  }
  port.on('message', ({ index, text, error, receipt }: CallReply) => advance(() => {
    const promise = pending.get(index)
    settled++
    if (error === undefined) context.newString(text).consume((value) => promise?.resolve(value))
    else context.newError(error).consume((value) => {
      if (receipt !== undefined) context.newString(receipt).consume((json) => {
        context.unwrapResult(context.callFunction(parse, context.undefined, json)).consume((parsed) => context.setProp(value, 'receipt', parsed))
      })
      promise?.reject(value)
    })
  }))
  port.postMessage({ type: 'ready' })
  setImmediate(() => advance(() => { result = context.unwrapResult(context.evalCode(source, 'mcp-code-mode.js')) }))
}

if (parentPort) void start(parentPort, workerData)
