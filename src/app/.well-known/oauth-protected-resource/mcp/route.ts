import { NextResponse } from 'next/server'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_11407_OAUTH_MCP_RESOURCE_405_FLAG } from '@/lib/flags/definitions/htpr-11407-oauth-mcp-resource-405'
import { POST as explainRefusal } from '../route'

export { GET, OPTIONS } from '../route'

async function refuseMethod(request: Request): Promise<Response> {
  try {
    if (await isFeatureEnabled(HTPR_11407_OAUTH_MCP_RESOURCE_405_FLAG, 0)) {
      return await explainRefusal(request)
    }
  } catch (error) {
    console.warn('[OAuth Metadata] MCP resource 405 flag check failed, sending an empty refusal:', error)
  }
  return new NextResponse(null, { status: 405 })
}

export async function POST(request: Request) {
  return refuseMethod(request)
}

export async function PUT(request: Request) {
  return refuseMethod(request)
}

export async function PATCH(request: Request) {
  return refuseMethod(request)
}

export async function DELETE(request: Request) {
  return refuseMethod(request)
}
