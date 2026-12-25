import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

export const CODE_MODE_LIMITS = Object.freeze({
  timeoutMs: 5000,
  guestCpuMs: 250,
  maxConcurrent: 8,
  maxCalls: 25,
  maxCodeLength: 16_384,
  maxJsonLength: 262_144,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 256 * 1024,
})

type WorkerMessage =
  | { type: 'ready' }
  | { type: 'call'; index: number; name: string; args: unknown }
  | { type: 'result'; text: string }
  | { type: 'error'; message: string }

const WORKER_FILE = path.join(process.cwd(), 'src', 'lib', 'mcp-server', 'code-sandbox-worker.ts')
let running = 0

export async function executeCodeSandbox(code: string, call: (name: string, args: unknown, index: number) => Promise<unknown>): Promise<unknown> {
  if (code.length > CODE_MODE_LIMITS.maxCodeLength) throw new Error('Code Mode script is too long')
  if (running >= CODE_MODE_LIMITS.maxConcurrent) throw new Error('Code Mode is busy; retry shortly')
  const runInCallerContext = AsyncLocalStorage.snapshot()
  const deadline = Date.now() + CODE_MODE_LIMITS.timeoutMs
  let active = true
  let queue = Promise.resolve()
  let watch: ReturnType<typeof setInterval> | undefined
  let worker: Worker | undefined
  running++
  try {
    const guest = new Worker(WORKER_FILE, { env: {}, execArgv: ['--no-warnings'], workerData: { limits: CODE_MODE_LIMITS, source: `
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
      })();
      ((stringify) => {
        "use strict";
        return (async () => stringify((await (async () => {\n${code}\n})()) ?? null))();
      })(JSON.stringify)
    ` } })
    worker = guest
    return await new Promise<unknown>((resolve, reject) => {
      let started: ReturnType<typeof guest.performance.eventLoopUtilization> | undefined
      const dispatch = async ({ index, name, args }: Extract<WorkerMessage, { type: 'call' }>) => {
        if (!active || Date.now() >= deadline) return
        try {
          const text = JSON.stringify(await runInCallerContext(call, name, args, index) ?? null)
          if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error('Code Mode tool result is too large')
          guest.postMessage({ index, text })
        } catch (error) {
          guest.postMessage({ index, error: error instanceof Error ? error.message : 'Code Mode tool call failed' })
        }
      }
      guest.once('error', reject)
      guest.once('exit', () => reject(new Error('Code Mode stopped unexpectedly')))
      guest.on('message', (message: WorkerMessage) => {
        if (message.type === 'ready') started = guest.performance.eventLoopUtilization()
        else if (message.type === 'call') queue = queue.then(() => dispatch(message))
        else if (message.type === 'error') reject(new Error(message.message))
        else resolve(JSON.parse(message.text))
      })
      const stop = (reason: string) => reject(new Error(`Code Mode ${reason}; check any in-flight writes before retrying`))
      watch = setInterval(() => {
        const cpuMs = started ? guest.performance.eventLoopUtilization(started).active : 0
        if (cpuMs > CODE_MODE_LIMITS.guestCpuMs) stop(`script used more than ${CODE_MODE_LIMITS.guestCpuMs} ms of CPU`)
        else if (Date.now() >= deadline) stop('execution timed out')
      }, 25)
    })
  } finally {
    active = false
    clearInterval(watch)
    await worker?.terminate()
    running--
  }
}
