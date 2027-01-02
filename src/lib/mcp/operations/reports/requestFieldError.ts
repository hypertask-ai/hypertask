import { NextResponse } from 'next/server'
import type { ZodError } from 'zod'

import { buildFieldError } from '@/lib/mcp/fieldError'

export function requestFieldError(error: Pick<ZodError, 'issues'>, input: Record<string, unknown>) {
  const [issue] = error.issues
  const field = String(issue.path[0])
  const allowedValues = issue.code === 'invalid_value' ? issue.values.map(String) : undefined
  return NextResponse.json(
    buildFieldError(input[field] === undefined ? 'missing_field' : 'invalid_field', field, issue.message, allowedValues),
    { status: 400 }
  )
}
