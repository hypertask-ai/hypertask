import { randomUUID } from 'node:crypto'
import type { AgentId, UserId } from '@/lib/ids'
import { z } from 'zod'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_9816_MCP_CODE_MODE_FLAG } from '@/lib/flags/definitions/htpr-9816-mcp-code-mode'
import { getRedis } from '@/lib/redis'
import { CONSOLIDATED_TOOL_DESCRIPTIONS } from './config/consolidated-descriptions'
import { READ_ACTIONS, buildCodeActionIndex, searchCodeCatalog } from './code-search'
import { jsonSchemaFor } from './deferred-tools'
import { CODE_MODE_LIMITS } from './code-sandbox'
import { executeCodeWorker } from './code-sandbox-host'
import { nearestToolName, unknownScriptToolMessage } from './nearest-tool'
import { resolveToolAnnotations } from './tool-annotations'
import { executeToolResult, redactModelFacingMessage } from './tool-response'
import type { PortableTool } from './stateless-http'

export const CODE_SEARCH_NAME = 'hypertask_code_search'
export const CODE_EXECUTE_NAME = 'hypertask_code_execute'
export const CODE_QUERY_NAME = 'hypertask_code_query'

const CODE_MODE_NAMES: ReadonlySet<string> = new Set([CODE_SEARCH_NAME, CODE_EXECUTE_NAME, CODE_QUERY_NAME])

const TOOL_ACTIONS: ReadonlyMap<string, readonly string[]> = new Map(
  CONSOLIDATED_TOOL_DESCRIPTIONS.map(({ name, actions }) => [name, Object.keys(actions)] as const),
)

function unknownActionMessage(name: string, action: string | null): string | undefined {
  const actions = TOOL_ACTIONS.get(name)
  if (action === null || !actions || actions.includes(action)) return undefined
  const shown = action.slice(0, 80)
  const nearest = nearestToolName(shown, actions)
  const advice = nearest ? `Did you mean '${nearest}'?` : `Its actions are ${actions.join(', ')}.`
  return `Unknown action '${shown}' on ${name.replace(/^hypertask_/, '')}. ${advice}`
}

const searchParameters = z.object({
  query: z.string('query is required').trim().min(1, 'query is required').max(200),
  category: z.string().max(80).optional().describe('Resource name, such as tasks'),
  limit: z.number().int().min(1).max(10).default(5),
}).strict()

const executeParameters = z.object({
  code: z.string().min(1).max(CODE_MODE_LIMITS.maxCodeLength).describe('Async JavaScript body returning JSON'),
}).strict()

export function isLeanCodeModeRequest(request: Request): boolean {
  const isCode = (value: string | null) => value?.trim().toLowerCase() === 'code'
  return isCode(new URL(request.url).searchParams.get('mode')) || isCode(request.headers.get('X-MCP-Mode'))
}

const SCRIPT_SLOT_TTL_MS = 60_000
const SCRIPT_SLOT_WAIT_MS = 500
const CLAIM_SCRIPT_SLOT = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`

const activeScriptCallers: string[] = []

function sharedSlotFailed(step: 'claim' | 'release', error: unknown): void {
  console.warn(`[code-mode] shared script slot ${step} failed`, { errorName: error instanceof Error ? error.name : 'unknown' })
}

async function withinSlotWait<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooSlow = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Redis did not answer in time')), SCRIPT_SLOT_WAIT_MS)
  })
  try {
    return await Promise.race([work, tooSlow])
  } finally {
    clearTimeout(timer)
  }
}

async function releaseSharedSlot(key: string, slot: string): Promise<void> {
  try {
    await withinSlotWait(getRedis().then((redis) => redis.zrem(key, slot)))
  } catch (error) {
    sharedSlotFailed('release', error)
  }
}

async function claimSharedSlot(key: string, slot: string): Promise<'granted' | 'full' | 'unavailable'> {
  const claim = getRedis().then((redis) => redis.eval(CLAIM_SCRIPT_SLOT, 1, key, slot, CODE_MODE_LIMITS.maxScriptsPerCaller, SCRIPT_SLOT_TTL_MS))
  try {
    return Number(await withinSlotWait(claim)) === 1 ? 'granted' : 'full'
  } catch (error) {
    sharedSlotFailed('claim', error)
    void claim.then(() => releaseSharedSlot(key, slot), () => undefined)
    return 'unavailable'
  }
}

function tooManyScripts(): Error {
  return failedRun(new Error(`too_many_concurrent_scripts: ${CODE_MODE_LIMITS.maxScriptsPerCaller} scripts are already running for this caller; wait for one to finish, then retry`), [], [])
}

async function withScriptSlot<T>(caller: string, run: () => Promise<T>): Promise<T> {
  if (activeScriptCallers.filter((active) => active === caller).length >= CODE_MODE_LIMITS.maxScriptsPerCaller) throw tooManyScripts()
  activeScriptCallers.push(caller)
  const key = `mcp:code-mode:scripts:${caller}`
  const slot = randomUUID()
  try {
    const claim = await claimSharedSlot(key, slot)
    if (claim === 'full') throw tooManyScripts()
    try {
      return await run()
    } finally {
      if (claim === 'granted') await releaseSharedSlot(key, slot)
    }
  } finally {
    activeScriptCallers.splice(activeScriptCallers.indexOf(caller), 1)
  }
}

function flagLookupFailed(error: unknown): false {
  console.warn('[code-mode] feature flag lookup failed', { errorName: error instanceof Error ? error.name : 'unknown' })
  return false
}

type JournalEntry = { index: number; tool: string; action: string | null; ok: boolean | null; ms: number; inFlight?: true; receipt?: unknown }

const CHECK_WRITES = 'check any in-flight writes before retrying'

function requestedAction(input: unknown): string | null {
  const action = input !== null && typeof input === 'object' && 'action' in input ? input.action : undefined
  return typeof action === 'string' ? action : null
}

class CallNotStartedError extends Error {}

function createCallJournal() {
  const entries: (JournalEntry & { startedAt: number })[] = []
  return {
    async record(index: number, tool: string, input: unknown, run: () => Promise<unknown>): Promise<unknown> {
      const entry: (typeof entries)[number] = {
        index, tool: tool.slice(0, 80), action: requestedAction(input)?.slice(0, 80) ?? null, ok: null, ms: 0, inFlight: true, startedAt: Date.now(),
      }
      entries.push(entry)
      try {
        const value = await run()
        entry.ok = true
        return value
      } catch (error) {
        if (error instanceof CallNotStartedError) entries.splice(entries.indexOf(entry), 1)
        entry.ok = false
        entry.receipt = (error as { receipt?: unknown } | null)?.receipt
        throw error
      } finally {
        entry.ms = Date.now() - entry.startedAt
        delete entry.inFlight
      }
    },
    snapshot: (): JournalEntry[] => entries.map(({ startedAt, receipt, ...entry }) => ({
      ...entry,
      ...(entry.inFlight ? { ms: Date.now() - startedAt } : {}),
      ...(receipt === undefined ? {} : { receipt }),
    })),
  }
}

function failedRun(error: unknown, calls: JournalEntry[], logs: string[], mode: ScriptMode = 'execute'): Error {
  const message = redactModelFacingMessage(error instanceof Error ? error.message : '') || 'Code Mode script failed'
  const summary = calls.map(({ index, tool, action, ok, inFlight, receipt }) =>
    `#${index} ${tool}${action ? ` ${action}` : ''} ${inFlight ? 'in flight' : ok ? 'ok' : receipt === undefined ? 'failed' : 'partly saved, see receipt'}`)
  const text = [
    message,
    ...(calls.length ? [`Calls started: ${summary.join('; ')}.`] : []),
    ...(mode === 'execute' && calls.length && !message.includes(CHECK_WRITES) ? [`Finished writes are not rolled back; ${CHECK_WRITES}.`] : []),
  ].join('\n')
  const structuredContent = { error: message, calls, ...(logs.length ? { logs } : {}) }
  return Object.assign(new Error(text), {
    toolResult: { content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: true },
  })
}

function partialReceipt(response: Awaited<ReturnType<typeof executeToolResult>>): unknown {
  if (response.structuredContent) return response.structuredContent
  const detail = response.content[1]
  if (detail?.type !== 'text') return undefined
  try { return JSON.parse(detail.text) } catch { return detail.text }
}

type ScriptMode = 'execute' | 'query'

const SCRIPT_CALLS_IN_FLIGHT: Record<ScriptMode, number> = { execute: 1, query: CODE_MODE_LIMITS.maxParallelReads }

const SCRIPT_TOOLS: Record<ScriptMode, Pick<PortableTool, 'name' | 'description'>> = {
  execute: {
    name: CODE_EXECUTE_NAME,
    description: 'Run an async JavaScript body with only hypertask.call(name, args), or hypertask.tasks.list(input, { limit }) for short. Return JSON. No Node, files, network or imports. Limits: 25 serialized calls, 5 seconds, 250 ms of script CPU, 16 MiB, 2 scripts at once. Uses caller permissions; cannot call Code Mode. Await every call; a failed call that is not awaited fails the run. Writes are not rolled back on error or timeout; check before retrying.',
  },
  query: {
    name: CODE_QUERY_NAME,
    description: 'Read-only hypertask_code_execute: writes are refused before they start. Runs 4 reads at once: return Promise.all([15, 16].map((project_id) => hypertask.tasks.list({ project_id })))',
  },
}

export async function appendCodeModeTools(tools: readonly PortableTool[], userId: UserId, options: { lean?: boolean; agentId?: AgentId | null } = {}): Promise<readonly PortableTool[]> {
  try {
    if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId)) return tools
  } catch (error) {
    flagLookupFailed(error)
    return tools
  }
  const catalog = tools.filter((tool) => !tool.hidden && !CODE_MODE_NAMES.has(tool.name))
  const caller = `${userId}:${options.agentId ?? ''}`
  const scriptTool = (mode: ScriptMode): PortableTool => ({
    ...SCRIPT_TOOLS[mode],
    annotations: resolveToolAnnotations(SCRIPT_TOOLS[mode].name),
    parameters: executeParameters,
    inputSchema: jsonSchemaFor(executeParameters),
    outputSchema: { type: 'object', properties: { result: {}, error: { type: 'string' }, warning: { type: 'string' }, calls: { type: 'array', items: { type: 'object' } }, logs: { type: 'array' } }, required: ['calls'] },
    execute: async (args, token, invocation) => {
      if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId).catch(flagLookupFailed)) throw new Error('Code Mode is unavailable')
      const { code } = executeParameters.parse(args)
      const execute: typeof executeCodeWorker = executeCodeWorker
      const journal = createCallJournal()
      const logs: string[] = []
      const result = await withScriptSlot(caller, () => execute(code, (name, input, index) => journal.record(index, name, input, async () => {
        if (CODE_MODE_NAMES.has(name)) throw new Error('Recursive Code Mode calls are not allowed')
        const tool = catalog.find((candidate) => candidate.name === name)
        if (!tool) throw new Error(TOOL_ACTIONS.has(name) ? 'Tool is unavailable for this caller' : unknownScriptToolMessage(name, catalog.map((candidate) => candidate.name)))
        const action = requestedAction(input)
        const unknownAction = unknownActionMessage(name, action)
        if (unknownAction) throw new Error(unknownAction)
        if (mode === 'query' && !READ_ACTIONS.has(`${name} ${action}`)) {
          throw new CallNotStartedError(`${CODE_QUERY_NAME} only runs reads, so ${name.slice(0, 80)} ${action?.slice(0, 80) ?? 'without an action'} was not started; use ${CODE_EXECUTE_NAME} for writes`)
        }
        const response = await executeToolResult(tool, input, token, invocation ? { ...invocation, requestId: `${invocation.requestId}:code:${index}` } : undefined)
        const text = response.content.find((item) => item.type === 'text')
        if (response.isError) throw Object.assign(new Error(text?.type === 'text' ? text.text : 'Tool call refused'), { receipt: partialReceipt(response) })
        if (response.structuredContent) return response.structuredContent
        if (text?.type !== 'text') return null
        try { return JSON.parse(text.text) } catch { return text.text }
      }), (text) => logs.push(text), SCRIPT_CALLS_IN_FLIGHT[mode], mode === 'execute').catch((error: unknown) => { throw failedRun(error, journal.snapshot(), logs, mode) }))
      const calls = journal.snapshot()
      const warning = calls.some((call) => call.ok === false) ? { warning: 'Some calls failed; check calls' } : {}
      return JSON.stringify({ result, calls, ...warning, ...(logs.length ? { logs } : {}) })
    },
  })
  return [...(options.lean ? [] : tools), {
    name: CODE_SEARCH_NAME,
    description: 'Find tools and actions in plain words, for example "create a task". Returns tools with matchedActions and inputFields; call hypertask.call(name, { action, input }) with those fields in input. Beside input, reads take response_format ("concise" or "detailed"), limit (maximum 50), offset and page. A tool without matchedActions takes its inputSchema fields directly. Search tool name plus action for every field. ' +
      `Tools (without hypertask_) and actions, some may need more access:\n${buildCodeActionIndex()}`,
    parameters: searchParameters,
    inputSchema: jsonSchemaFor(searchParameters),
    annotations: resolveToolAnnotations(CODE_SEARCH_NAME),
    outputSchema: { type: 'object', properties: { tools: { type: 'array', items: { type: 'object' } }, guidance: { type: 'string' } }, required: ['tools'] },
    execute: async (args) => {
      if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId).catch(flagLookupFailed)) throw new Error('Code Mode is unavailable')
      const { query, category, limit } = searchParameters.parse(args)
      const candidates = category ? catalog.filter((tool) => tool.name.replace(/^hypertask_/, '').includes(category.trim().toLowerCase())) : catalog
      return JSON.stringify(searchCodeCatalog(candidates, query, limit))
    },
  }, scriptTool('execute'), scriptTool('query')]
}
