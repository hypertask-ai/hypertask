import { internalServerProblem } from '@/lib/api/problemDetails'
import { refusalOf } from '@/lib/api/refusal'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import {
  checkMcpRouteRateLimit,
  mcpRouteUnauthorizedResponse,
  validateMcpRouteAuth,
} from '@/lib/mcp/routeWrapper'
import { NextResponse, type NextRequest } from 'next/server'
import type { z } from 'zod'

type QuerySchema = z.ZodObject<z.ZodRawShape>

type QueryContract<Schema extends QuerySchema> = {
  schema: Schema
  refuse: (error: Pick<z.ZodError, 'issues'>, input: Record<string, unknown>) => Response
}

type ReadOperation<Query> = {
  read: (input: { request: NextRequest; ctx: McpAuthContext; query: Query }) => Promise<object>
  mapError?: (error: unknown) => Response | null
}

type QueryReadOperation<Schema extends QuerySchema> = ReadOperation<z.output<Schema>> & { query: QueryContract<Schema> }
type PlainReadOperation = ReadOperation<undefined> & { query?: undefined }
type ReadHandler = (request: NextRequest) => Promise<Response>

function runRead<Schema extends QuerySchema>(
  operation: QueryReadOperation<Schema> | PlainReadOperation,
  request: NextRequest,
  ctx: McpAuthContext,
): Promise<object> | Response {
  if (operation.query === undefined) return operation.read({ request, ctx, query: undefined })
  const extractQuery = readQueryParams
  const input = extractQuery(operation.query.schema, request.nextUrl.searchParams)
  const parsed = operation.query.schema.safeParse(input)
  if (!parsed.success) return operation.query.refuse(parsed.error, input)
  return operation.read({ request, ctx, query: parsed.data })
}

export function defineReadOperation<Schema extends QuerySchema>(operation: QueryReadOperation<Schema>): ReadHandler
export function defineReadOperation(operation: PlainReadOperation): ReadHandler
export function defineReadOperation<Schema extends QuerySchema>(
  operation: QueryReadOperation<Schema> | PlainReadOperation,
): ReadHandler {
  return async (request) => {
    try {
      const ctx = await validateMcpRouteAuth(request)
      if (!ctx) return await mcpRouteUnauthorizedResponse(request)

      const rateLimited = await checkMcpRouteRateLimit(request)
      if (rateLimited) return rateLimited

      const reply = await runRead(operation, request, ctx)
      return reply instanceof Response ? reply : NextResponse.json(reply)
    } catch (error) {
      const mapped = operation.mapError?.(error)
      if (mapped) return mapped
      if (refusalOf(error)) throw error
      reportMcpOperationCrash(request, error)
      return internalServerProblem(error, request)
    }
  }
}
