import { NextRequest, NextResponse } from 'next/server'
import { validateMcpAuth, mcpUnauthorizedResponse } from '@/lib/mcp/auth'
import { AiFeedbackError, fileAiFeedback } from '@/lib/aiFeedback/report'
import { aiFeedbackSchema } from '@/lib/aiFeedback/input'

export async function POST(request: NextRequest) {
  const ctx = await validateMcpAuth(request, { deferManagementPermissionCheck: true })
  if (!ctx) return mcpUnauthorizedResponse(request)
  const body = await request.json().catch(() => null)
  const parsed = aiFeedbackSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ success: false, error: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ') }, { status: 400 })
  try {
    return NextResponse.json(await fileAiFeedback(parsed.data, ctx.user.id, { origin: 'agent', agentName: ctx.agentDisplayName }))
  } catch (error) {
    if (error instanceof AiFeedbackError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
    return NextResponse.json({ success: false, error: 'Unable to file AI feedback' }, { status: 503 })
  }
}
