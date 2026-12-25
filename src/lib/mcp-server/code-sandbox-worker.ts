import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten-core'
import type { CODE_MODE_LIMITS } from './code-sandbox'

async function start(port: MessagePort, source: string, limits: typeof CODE_MODE_LIMITS) {
  const runtime = (await newQuickJSWASMModuleFromVariant(variant)).newRuntime()
  runtime.setMemoryLimit(limits.memoryBytes)
  runtime.setMaxStackSize(limits.stackBytes)
  const context = runtime.newContext()
  const pending = new Map<number, QuickJSDeferredPromise>()
  let calls = 0
  let settled = 0
  let result: QuickJSHandle
  const bridge = context.newFunction('call', (nameHandle, argsHandle) => {
    if (++calls > limits.maxCalls) throw new Error('Code Mode tool call limit exceeded')
    if (context.typeof(nameHandle) !== 'string' || context.typeof(argsHandle) !== 'string') {
      throw new Error('Code Mode calls require a tool name and JSON arguments')
    }
    const name = context.getString(nameHandle)
    const json = context.getString(argsHandle)
    if (json.length > limits.maxJsonLength) throw new Error('Code Mode arguments are too large')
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
      if (text.length > limits.maxJsonLength) throw new Error('Code Mode output is too large')
      port.postMessage({ type: 'result', text })
    } catch (error) {
      port.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Code Mode script failed' })
    }
  }
  port.on('message', ({ index, text, error }: { index: number; text: string; error?: string }) => advance(() => {
    const promise = pending.get(index)
    settled++
    if (error === undefined) context.newString(text).consume((value) => promise?.resolve(value))
    else context.newError(error).consume((value) => promise?.reject(value))
  }))
  port.postMessage({ type: 'ready' })
  setImmediate(() => advance(() => { result = context.unwrapResult(context.evalCode(source, 'mcp-code-mode.js')) }))
}

if (parentPort) void start(parentPort, workerData.source, workerData.limits)
