import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import type { UserId } from '@/lib/ids'
import { getFeatureCatalog } from '@/lib/mcp/featureCatalog'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import {
  wrapMcpRoute,
  validateMcpRouteAuth as validateMcpAuth,
  checkMcpRouteRateLimit as checkMcpRateLimit,
} from '@/lib/mcp/routeWrapper'

export const GET = wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)
    if (!ctx) return createUnauthorizedResponse('Invalid or missing authentication token.')


    return NextResponse.json({
      success: true,
      scope: 'Every enabled feature-kind flag plus core product destinations, with verified URLs where known. Availability is for the authenticated user, not a mentioned recipient.',
      features: await getFeatureCatalog(ctx.user.id as UserId),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 })
  }
})
