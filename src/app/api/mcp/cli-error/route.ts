import type { UserId } from '@/lib/ids'
import { NextRequest, NextResponse } from 'next/server'
import { wrapMcpRoute, validateMcpRouteAuth, mcpRouteUnauthorizedResponse } from '@/lib/mcp/routeWrapper'
import { cliErrorReportSchema, reserveCliErrorReport } from '@/lib/cliErrorReport'

export const POST = wrapMcpRoute(async (request: NextRequest) => {
  const ctx = await validateMcpRouteAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) return mcpRouteUnauthorizedResponse(request)
  const parsed = cliErrorReportSchema.safeParse(await request.json().catch((error: unknown) => {
    console.warn('[mcp cli-error] Could not parse the request body', error instanceof Error ? error.name : 'unknown')
    return null
  }))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid CLI error report' }, { status: 400 })
  try {
    if (!await reserveCliErrorReport(ctx.user.id as UserId)) return new NextResponse(null, { status: 204 })
  } catch {
    return NextResponse.json({ error: 'Unable to report CLI error' }, { status: 503 })
  }
  const { command, error, status, version, os } = parsed.data
  console.error('%s', `[cli-error] ${command}: ${error}${status ? ` (HTTP ${status})` : ''} v${version} ${os}`)
  return new NextResponse(null, { status: 204 })
})
