import { NextRequest, NextResponse } from 'next/server'
import { wrapMcpRoute, validateMcpRouteAuth, mcpRouteUnauthorizedResponse } from '@/lib/mcp/routeWrapper'
import { AiFeedbackError, fileAiFeedback } from '@/lib/aiFeedback/report'

export const POST = wrapMcpRoute(async (request: NextRequest) => {
  const ctx = await validateMcpRouteAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) return mcpRouteUnauthorizedResponse(request)
  const body = await request.json().catch(() => null)
  try {
    return NextResponse.json(await fileAiFeedback(body, ctx.user.id, { origin: 'agent', agentName: ctx.agentDisplayName }))
  } catch (error) {
    if (error instanceof AiFeedbackError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
    return NextResponse.json({ success: false, error: 'Unable to file AI feedback' }, { status: 503 })
  }
})
