import { NextRequest } from 'next/server'
import { STATUS_CODES } from 'node:http'
import type { IApiClient } from '@/lib/mcp-server/types'
import { generateCorrelationId } from '@/lib/mcp-server/utils/correlation'
import { ApiError, mapHttpErrorToMcpError } from '@/lib/mcp-server/utils/errors'
import { checkMcpRateLimit } from './auth'
import type { McpAuthContext } from './auth/types'
import { bindMcpOperationContext } from './operationContext'
import { executeMcpOperation } from './operations'
import { reportServerFault } from './routeWrapper'

const OPERATION_ORIGIN = 'http://mcp.internal'

export function createDirectOperationClient(
  token: string,
  auth: McpAuthContext
): IApiClient {
  let rateLimitCheck: Promise<Response | null> | undefined
  return {
    async makeRequest<T>(endpoint: string, options: RequestInit = {}, correlationId?: string): Promise<T> {
      const url = new URL(endpoint, OPERATION_ORIGIN)
      if (url.origin !== OPERATION_ORIGIN || !url.pathname.startsWith('/mcp/')) {
        throw new ApiError('Invalid MCP operation endpoint')
      }

      const headers = new Headers(options.headers)
      headers.set('Authorization', `Bearer ${token}`)
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
      const requestCorrelationId = correlationId ?? generateCorrelationId()
      headers.set('X-Correlation-ID', requestCorrelationId)

      const request = new NextRequest(url, { ...options, headers, signal: options.signal ?? undefined })
      bindMcpOperationContext(request, auth, false)

      rateLimitCheck ??= checkMcpRateLimit(request)
      const limited = await rateLimitCheck
      bindMcpOperationContext(request, auth, true)

      let response: Response
      try {
        response = limited ? limited.clone() : await executeMcpOperation(request)
      } catch (error) {
        if (error instanceof ApiError && error.httpStatus !== undefined && error.httpStatus >= 400 && error.httpStatus < 500) {
          console.warn('[MCP] caller refusal', error.message)
          throw mapHttpErrorToMcpError(error.httpStatus, error.message, requestCorrelationId, error.httpResponse)
        }
        reportServerFault(request, error)
        throw mapHttpErrorToMcpError(500, 'HTTP 500: Internal Server Error', requestCorrelationId)
      }

      const text = await response.text()
      let data: unknown = text
      try {
        data = JSON.parse(text)
      } catch (error) {
        console.warn("[directOperationClient] Response body is not JSON, using raw text", error instanceof Error ? error.message : String(error))
      }

      if (!response.ok) {
        const body = typeof data === 'object' && data !== null ? data as Record<string, unknown> : {}
        const message = typeof body.message === 'string' && body.message ? body.message
          : typeof body.error === 'string' && body.error ? body.error
            : `HTTP ${response.status}: ${response.statusText || STATUS_CODES[response.status] || ''}`
        throw mapHttpErrorToMcpError(response.status, message, requestCorrelationId, data)
      }

      return data as T
    },
  }
}
