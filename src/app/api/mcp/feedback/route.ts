import { NextRequest, NextResponse } from 'next/server'
import { wrapMcpRoute, validateMcpRouteAuth, mcpRouteUnauthorizedResponse } from '@/lib/mcp/routeWrapper'
import { aiFeedbackSchema, feedbackIssueMessage } from '@/lib/aiFeedback/input'
import { AiFeedbackError, fileAiFeedback } from '@/lib/aiFeedback/report'

export const POST = wrapMcpRoute(async (request: NextRequest) => {
  const ctx = await validateMcpRouteAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) return mcpRouteUnauthorizedResponse(request)
  const rawBody: unknown = await request.json().catch(() => {
    console.warn('[ai-feedback] report body is not valid JSON')
    return null
  })
  const parsed = aiFeedbackSchema.safeParse(rawBody)
  if (!parsed.success) return NextResponse.json({ success: false, error: feedbackIssueMessage(parsed.error) }, { status: 400 })
  try {
    return NextResponse.json(await fileAiFeedback(parsed.data, ctx.user.id, { origin: 'agent', agentName: ctx.agentDisplayName }))
  } catch (error) {
    if (error instanceof AiFeedbackError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
    return NextResponse.json({ success: false, error: 'Unable to file AI feedback' }, { status: 503 })
  }
})
