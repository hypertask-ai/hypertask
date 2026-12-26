import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { handleBatchBody } from '@/lib/mcp/tasks/batchTasks'

const batchBodySchema = z.looseObject({
  op: z.unknown().optional(),
  task_ids: z.unknown().optional(),
  ticket_numbers: z.unknown().optional(),
  identifiers: z.unknown().optional(),
  project_id: z.unknown().optional(),
  updates: z.unknown().optional(),
})

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited
  const ctx = await validateMcpAuth(request)
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'body',
        'Request body must be valid JSON'
      ),
      { status: 400 }
    )
  }

  const parsed = batchBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      buildFieldError('invalid_field', 'body', 'Request body must be a JSON object'),
      { status: 400 }
    )
  }

  return handleBatchBody(request, ctx, parsed.data)

  })(request)
}
