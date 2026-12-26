import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import {
  checkMcpRateLimit,
  mcpUnauthorizedResponse,
  validateMcpAuth,
} from '@/lib/mcp/auth'

async function notFound(request: NextRequest) {
  const rateLimited = await checkMcpRateLimit(request)
  if (rateLimited) return rateLimited

  const ctx = await validateMcpAuth(request)
  if (!ctx) return await mcpUnauthorizedResponse(request)

  return NextResponse.json(
    {
      success: false,
      error: 'Not found',
      code: 'not_found',
      ...problemFields(404, 'No API route matches this path and method.', request),
    },
    { status: 404, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } },
  )
}

export const GET = wrapMcpRoute(notFound)
export const POST = wrapMcpRoute(notFound)
export const PUT = wrapMcpRoute(notFound)
export const PATCH = wrapMcpRoute(notFound)
export const DELETE = wrapMcpRoute(notFound)
export const HEAD = wrapMcpRoute(notFound)
export const OPTIONS = wrapMcpRoute(notFound)
