import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { CODE_MODE_LIMITS, FLUENT_CLIENT, guestSource } from './code-sandbox'

type WorkerMessage =
  | { type: 'ready' }
  | { type: 'call'; index: number; name: string; args: unknown }
  | { type: 'log'; text: string }
  | { type: 'result'; text: string }
  | { type: 'error'; message: string }

const WORKER_FILE = path.join(process.cwd(), 'src', 'lib', 'mcp-server', 'code-sandbox-worker.ts')
let running = 0

const TRACK_CALLS = `(async (run) => {
  const { apply } = Reflect, { then, finally: settle } = Promise.prototype, { defineProperties } = Object
  const entries = []
  const track = (promise) => {
    const entry = { promise, handled: false, settled: false }
    entries.push(entry)
    const done = () => { entry.settled = true }
    apply(then, promise, [done, done])
    const chain = (onValue, onError) => {
      entry.handled = true
      return track(apply(then, promise, [onValue, onError]))
    }
    return defineProperties(promise, {
      constructor: { value: undefined },
      then: { value: chain },
      catch: { value: (onError) => { done(); return chain(undefined, onError) } },
      finally: { value: (onDone) => track(apply(settle, promise, [onDone])) },
    })
  }
  const { call } = hypertask
  const output = await run(${FLUENT_CLIENT}((name, args) => track(call(name, args))))
  for (let idleTurns = 0; idleTurns < 20; idleTurns++) {
    for (const entry of entries) {
      if (entry.handled && entry.settled) continue
      idleTurns = 0
      entry.handled = entry.settled = true
      try { await apply(then, entry.promise, []) } catch (error) {
        throw new Error('The script returned without awaiting a call that failed: ' + (error?.message ?? error))
      }
    }
    await null
  }
  return output
})`

function workerInput(code: string) {
  const [before] = guestSource(`return ${TRACK_CALLS}(async (hypertask) => {{\n\0\n}})`).split('\0')
  const firstLine = before.split('\n').length
  return {
    limits: CODE_MODE_LIMITS,
    source: guestSource(`return ${TRACK_CALLS}(async (hypertask) => {{\n${code}\n}})`),
    firstLine,
    lastLine: firstLine + code.split('\n').length - 1,
  }
}

export async function executeCodeWorker(code: string, call: (name: string, args: unknown, index: number) => Promise<unknown>, onLog?: (text: string) => void, maxInFlight = 1, mayWrite = true): Promise<unknown> {
  if (code.length > CODE_MODE_LIMITS.maxCodeLength) throw new Error('Code Mode script is too long')
  if (running >= CODE_MODE_LIMITS.maxConcurrent) throw new Error('Code Mode is busy; retry shortly')
  const runInCallerContext = AsyncLocalStorage.snapshot()
  const deadline = Date.now() + CODE_MODE_LIMITS.timeoutMs
  let active = true
  const waiting: Extract<WorkerMessage, { type: 'call' }>[] = []
  let inFlight = 0
  let watch: ReturnType<typeof setInterval> | undefined
  let worker: Worker | undefined
  running++
  try {
    const guest = new Worker(WORKER_FILE, { env: {}, execArgv: ['--no-warnings'], workerData: workerInput(code) })
    worker = guest
    return await new Promise<unknown>((resolve, reject) => {
      let started: ReturnType<typeof guest.performance.eventLoopUtilization> | undefined
      const dispatch = async ({ index, name, args }: Extract<WorkerMessage, { type: 'call' }>) => {
        if (!active || Date.now() >= deadline) return
        try {
          const text = JSON.stringify(await runInCallerContext(call, name, args, index) ?? null)
          if (text.length > CODE_MODE_LIMITS.maxJsonLength) throw new Error(`Code Mode tool result is too large: ${text.length} characters, limit ${CODE_MODE_LIMITS.maxJsonLength}`)
          guest.postMessage({ index, text })
        } catch (error) {
          const receipt = (error as { receipt?: unknown } | null)?.receipt
          guest.postMessage({
            index,
            error: error instanceof Error ? error.message : 'Code Mode tool call failed',
            ...(receipt === undefined ? {} : { receipt: JSON.stringify(receipt) }),
          })
        }
      }
      const startWaitingCalls = () => {
        while (inFlight < maxInFlight) {
          const next = waiting.shift()
          if (!next) return
          inFlight++
          void dispatch(next).finally(() => {
            inFlight--
            startWaitingCalls()
          })
        }
      }
      guest.once('error', (error) => {
        console.warn('[code-mode] worker failed', { errorName: error instanceof Error ? error.name : 'unknown' })
        reject(new Error('Code Mode stopped because of a server fault'))
      })
      guest.once('exit', () => reject(new Error('Code Mode stopped unexpectedly')))
      guest.on('message', (message: WorkerMessage) => {
        if (message.type === 'ready') started = guest.performance.eventLoopUtilization()
        else if (message.type === 'call') {
          waiting.push(message)
          startWaitingCalls()
        }
        else if (message.type === 'log') onLog?.(message.text)
        else if (message.type === 'error') reject(new Error(message.message))
        else resolve(JSON.parse(message.text))
      })
      const stop = (reason: string) => reject(new Error(`Code Mode ${reason}${mayWrite ? '; check any in-flight writes before retrying' : ''}`))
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
