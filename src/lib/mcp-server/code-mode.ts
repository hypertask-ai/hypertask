import type { UserId } from '@/lib/ids'
import { z } from 'zod'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_10657_MCP_ABUSE_LIMITS_FLAG } from '@/lib/flags/definitions/htpr-10657-mcp-abuse-limits'
import { HTPR_9816_MCP_CODE_MODE_FLAG } from '@/lib/flags/definitions/htpr-9816-mcp-code-mode'
import { searchCodeCatalog } from './code-search'
import { jsonSchemaFor } from './deferred-tools'
import { executeCodeSandbox, CODE_MODE_LIMITS } from './code-sandbox'
import { executeCodeWorker } from './code-sandbox-host'
import { executeToolResult } from './tool-response'
import type { PortableTool } from './stateless-http'

export const CODE_SEARCH_NAME = 'hypertask_code_search'
export const CODE_EXECUTE_NAME = 'hypertask_code_execute'

const searchParameters = z.object({
  query: z.string().max(200).default(''),
  category: z.string().max(80).optional().describe('Resource name, for example tasks, projects, or comments'),
  limit: z.number().int().min(1).max(10).default(5),
}).strict()

const executeParameters = z.object({
  code: z.string().min(1).max(CODE_MODE_LIMITS.maxCodeLength).describe('Async JavaScript body; await hypertask.call(name, args) and return a JSON-serializable value'),
}).strict()

export function isLeanCodeModeRequest(request: Request): boolean {
  const isCode = (value: string | null) => value?.trim().toLowerCase() === 'code'
  return isCode(new URL(request.url).searchParams.get('mode')) || isCode(request.headers.get('X-MCP-Mode'))
}

function flagLookupFailed(error: unknown): false {
  console.warn('[code-mode] feature flag lookup failed', { errorName: error instanceof Error ? error.name : 'unknown' })
  return false
}

export async function appendCodeModeTools(tools: readonly PortableTool[], userId: UserId | number, options: { lean?: boolean } = {}): Promise<readonly PortableTool[]> {
  try {
    if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId)) return tools
  } catch (error) {
    flagLookupFailed(error)
    return tools
  }
  const catalog = tools.filter((tool) => !tool.hidden && tool.name !== CODE_SEARCH_NAME && tool.name !== CODE_EXECUTE_NAME)
  return [...(options.lean ? [] : tools), {
    name: CODE_SEARCH_NAME,
    description: 'Search the caller-accessible MCP operations in plain words, for example "create a task". Returns ranked tools with matchedActions and compact inputFields per action; call hypertask.call(name, { action, input }) with those fields inside input. Beside input, reads also take response_format ("concise" by default; "detailed" adds descriptions and full fields), limit (default 20, maximum 50), offset and page. A tool without matchedActions takes its inputSchema fields directly. Search a tool name plus an action for every field of that action.',
    parameters: searchParameters,
    inputSchema: jsonSchemaFor(searchParameters),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    outputSchema: { type: 'object', properties: { tools: { type: 'array', items: { type: 'object' } }, guidance: { type: 'string' } }, required: ['tools'] },
    execute: async (args) => {
      if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId).catch(flagLookupFailed)) throw new Error('Code Mode is unavailable')
      const { query, category, limit } = searchParameters.parse(args)
      const candidates = category ? catalog.filter((tool) => tool.name.replace(/^hypertask_/, '').includes(category.trim().toLowerCase())) : catalog
      return JSON.stringify(searchCodeCatalog(candidates, query, limit))
    },
  }, {
    name: CODE_EXECUTE_NAME,
    description: 'Run an async JavaScript body in an isolated runtime exposing only hypertask.call(name, args). Return JSON. No Node, files, environment, network, imports or dynamic code generation. Maximum 25 serialized tool calls, 5 seconds, 250 ms of script CPU, 16 MiB memory, 262144 JSON characters per boundary. Uses existing caller permissions; cannot invoke Code Mode recursively. Not a transaction: completed or in-flight writes are not rolled back on error or timeout; check before retrying.',
    parameters: executeParameters,
    inputSchema: jsonSchemaFor(executeParameters),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    outputSchema: { type: 'object', properties: { result: {} }, required: ['result'] },
    execute: async (args, token, invocation) => {
      if (!await isFeatureEnabled(HTPR_9816_MCP_CODE_MODE_FLAG, userId).catch(flagLookupFailed)) throw new Error('Code Mode is unavailable')
      const { code } = executeParameters.parse(args)
      const execute = await isFeatureEnabled(HTPR_10657_MCP_ABUSE_LIMITS_FLAG, userId).catch(flagLookupFailed) ? executeCodeWorker : executeCodeSandbox
      const result = await execute(code, async (name, input, index) => {
        if (name === CODE_EXECUTE_NAME || name === CODE_SEARCH_NAME) throw new Error('Recursive Code Mode calls are not allowed')
        const tool = catalog.find((candidate) => candidate.name === name)
        if (!tool) throw new Error('Tool is unavailable for this caller')
        const response = await executeToolResult(tool, input, token, invocation ? { ...invocation, requestId: `${invocation.requestId}:code:${index}` } : undefined)
        const text = response.content.find((item) => item.type === 'text')
        if (response.isError) throw new Error(text?.type === 'text' ? text.text : 'Tool call refused')
        if (response.structuredContent) return response.structuredContent
        if (text?.type !== 'text') return null
        try { return JSON.parse(text.text) } catch { return text.text }
      })
      return JSON.stringify({ result })
    },
  }]
}
