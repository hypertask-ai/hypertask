import { z } from 'zod'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import { buildFieldError } from '@/lib/mcp/fieldError'
import {
  handleBatchBody,
} from '@/lib/mcp/tasks/batchTasks'

const dbIdSchema = z.number().int().positive().max(2147483647)
const batchSchema = z.record(z.string(), z.unknown()).superRefine((body, ctx) => {
  const fail = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message })
  if (body.op === 'get') {
    if (Array.isArray(body.ticket_numbers)) {
      if (!z.array(z.string().trim().min(1)).safeParse(body.ticket_numbers).success) fail('ticket_numbers', 'ticket_numbers must be an array of non-empty strings')
    } else if (Array.isArray(body.identifiers)) {
      if (!z.array(z.record(z.string(), z.unknown())).safeParse(body.identifiers).success) fail('identifiers', 'identifiers must be an array of identifier objects')
    } else if (Array.isArray(body.task_ids) && body.task_ids.length > 100) {
      fail('task_ids', 'task_ids cannot contain more than 100 items')
    } else if (!z.array(z.number().int().positive()).safeParse(body.task_ids).success) {
      fail('task_ids', 'task_ids must be an array of positive integers')
    }
  } else if (body.op === 'update') {
    if (!Array.isArray(body.updates)) fail('updates', 'updates must be an array')
  } else {
    fail('op', 'op must be either "get" or "update"')
  }
  const rows = [body, ...(Array.isArray(body.identifiers) ? body.identifiers : []), ...(Array.isArray(body.updates) ? body.updates : [])]
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    for (const field of ['task_id', 'task_ids', 'project_id', 'unique_index', 'sectionId', 'parent_task_id', 'assignee', 'labels', 'add_labels', 'remove_labels', 'skip_if_labels_present']) {
      const value = (row as Record<string, unknown>)[field]
      for (const id of Array.isArray(value) ? value : [value]) {
        if (typeof id === 'number' && !dbIdSchema.safeParse(id).success) {
          ctx.addIssue({ code: 'custom', path: [field], message: field === 'task_ids' ? 'task_ids must be an array of positive integers' : `${field} must be a positive integer` })
        }
      }
    }
  }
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

  const body = await request.json().catch(() => undefined)
  if (body === undefined) {
    return NextResponse.json(
      buildFieldError(
        'invalid_field',
        'body',
        'Request body must be valid JSON'
      ),
      { status: 400 }
    )
  }

  const parsed = batchSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return NextResponse.json(buildFieldError('invalid_field', String(issue.path[0] ?? 'body'), issue.code === 'custom' ? issue.message : 'Request body must be a JSON object'), { status: 400 })
  }
  return handleBatchBody(request, ctx, parsed.data)

  })(request)
}
