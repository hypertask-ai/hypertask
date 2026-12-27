import { NextResponse } from 'next/server'
import { buildFieldError } from '@/lib/mcp/fieldError'
import type { validateProjectMemberIds } from '@/lib/mcp/tasks/services'

type MemberCheck = Awaited<ReturnType<typeof validateProjectMemberIds>>

export function refuseField(
  dryRun: boolean,
  status: number,
  fieldError: Parameters<typeof buildFieldError>,
  details?: Record<string, unknown>
) {
  const body = { ...buildFieldError(...fieldError), ...(details && { details }), ...(dryRun && { valid: false }) }
  return NextResponse.json(body, { status })
}

export function refuseNonMembers(dryRun: boolean, field: 'mentions' | 'text', memberCheck: MemberCheck) {
  if (memberCheck.error) {
    const { status, message } = memberCheck.error
    return refuseField(dryRun, status, [status === 404 ? 'not_found' : 'invalid_field', field, message])
  }
  const { invalidIds } = memberCheck
  if (invalidIds.length === 0) return null
  const message = `User(s) ${invalidIds.join(', ')} are not members of this project and cannot be mentioned.`
  return refuseField(dryRun, 400, ['invalid_field', field, message], { field, code: 'not_project_member', invalidIds })
}

export function refuseListQuery(message: string) {
  return NextResponse.json({ success: false, error: 'Validation error', message }, { status: 400 })
}

export function errorReply(status: number, error: string) {
  return NextResponse.json({ success: false, error }, { status })
}
