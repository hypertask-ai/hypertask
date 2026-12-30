import { NextResponse } from 'next/server'

import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { unknownProjectionFields } from '@/lib/mcp/listQuery'

export function rejectUnknownFields(
  fields: string[],
  allowed: readonly string[],
  request: Request,
): NextResponse | null {
  if (fields.length === 0) return null
  const unknown = unknownProjectionFields(fields, allowed)
  if (unknown.length === 0) return null
  const message = `fields must be a comma-separated subset of: ${allowed.join(', ')} (not known: ${unknown.join(', ')})`
  return NextResponse.json(
    { ...buildFieldError('invalid_field', 'fields', message, allowed), ...problemFields(400, message, request) },
    { status: 400, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } },
  )
}
