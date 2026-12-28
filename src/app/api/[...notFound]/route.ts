import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails'
import { attachRequestId } from '@/lib/api/requestId'
import { NextRequest, NextResponse } from 'next/server'

async function notFound(request: NextRequest) {
  const detail = 'API endpoint not found'
  return attachRequestId(request, NextResponse.json(
    { success: false, error: detail, code: 'not_found', ...problemFields(404, detail, request) },
    { status: 404, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } },
  ))
}

export const GET = notFound
export const POST = notFound
export const PUT = notFound
export const PATCH = notFound
export const DELETE = notFound
export const HEAD = notFound
export const OPTIONS = notFound
