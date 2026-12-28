import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { DATABASE_INT_MAX } from '@/lib/ids'

import { buildFieldError } from '@/lib/mcp/fieldError'
import { handleBatchBody } from '@/lib/mcp/tasks/batchTasks'

const positiveId = z.number().int().positive().max(DATABASE_INT_MAX)
const ticketNumber = z.string().min(1)

const batchBodySchema = z.looseObject({
  op: z.enum(['get', 'update']),
  task_ids: z.array(positiveId).max(100).optional(),
  ticket_numbers: z.array(ticketNumber).max(100).optional(),
  identifiers: z.array(z.looseObject({
    task_id: positiveId.optional(),
    ticket_number: ticketNumber.optional(),
    unique_index: positiveId.optional(),
    project_id: positiveId.optional(),
  })).max(100).optional(),
  project_id: positiveId.optional(),
  updates: z.array(z.looseObject({
    task_id: positiveId,
    title: z.string().optional(),
    description: z.string().optional(),
    content_type: z.enum(['html', 'markdown']).optional(),
    priority: z.number().int().min(0).max(4).optional(),
    sectionId: positiveId.optional(),
    labels: z.array(z.union([z.string(), z.number()])).optional(),
    due_date: z.string().nullish(),
    assignee: z.array(positiveId).optional(),
  })).max(100).optional(),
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
  return handleBatchBody(request, ctx, parsed.success ? parsed.data : rawBody)

  })(request)
}
