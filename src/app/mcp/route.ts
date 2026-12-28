import { attachRequestId } from '@/lib/api/requestId'
import { mcpHandler } from '@/lib/mcp-server/handler'
import { mcpInternalErrorResponse, methodNotAllowed } from '@/lib/mcp-server/stateless-http'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'

export const maxDuration = 800

async function answerMcp(request: Request): Promise<Response> {
  try {
    return attachRequestId(request, await mcpHandler(request))
  } catch (error) {
    console.error('[MCP] transport failed', error)
    reportMcpOperationCrash(request, error)
    return attachRequestId(request, mcpInternalErrorResponse())
  }
}

export { answerMcp as GET, answerMcp as POST, answerMcp as OPTIONS, methodNotAllowed as PUT, methodNotAllowed as PATCH, methodNotAllowed as DELETE }
