import { NextResponse } from 'next/server'
import { PROBLEM_CONTENT_TYPE, problemFields } from './problemDetails'
import { attachRequestId } from './requestId'

export function methodNotAllowedProblem(request: Request, allow: string): NextResponse {
  const detail = `Method ${request.method} not allowed. Allowed: ${allow}`
  return attachRequestId(request, NextResponse.json(
    { success: false, code: 'method_not_allowed', ...problemFields(405, detail, request), error: detail },
    { status: 405, headers: { Allow: allow, 'Content-Type': PROBLEM_CONTENT_TYPE } },
  ))
}
