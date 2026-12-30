import { NextResponse } from 'next/server'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_11255_OAUTH_DISCOVERY_405_FLAG } from '@/lib/flags/definitions/htpr-11255-oauth-discovery-405'
import { HTPR_11436_OAUTH_RESOURCE_PREFLIGHT_FLAG } from '@/lib/flags/definitions/htpr-11436-oauth-resource-preflight'
import { methodNotAllowedProblem } from '@/lib/api/methodNotAllowedProblem'
import { withOpenCors } from '@/lib/net/publicFormEndpoint'
import { getMcpRequestOrigin, MCP_RESOURCE_URL } from '@/lib/mcp-server/resource-url'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
}

export async function GET(request: Request): Promise<Response> {
  const origin = await getMcpRequestOrigin(request)
  return Response.json(
    {
      resource: origin ? `${origin}/mcp` : MCP_RESOURCE_URL,
      authorization_servers: ['https://app.hypertask.ai'],
      scopes_supported: ['mcp:full'],
      bearer_methods_supported: ['header'],
    },
    { headers: corsHeaders }
  )
}

async function refuseMethod(request: Request): Promise<Response> {
  try {
    if (await isFeatureEnabled(HTPR_11255_OAUTH_DISCOVERY_405_FLAG, 0)) {
      return withOpenCors(methodNotAllowedProblem(request, 'GET, HEAD, OPTIONS'), 'GET')
    }
  } catch (error) {
    console.warn('[OAuth Metadata] 405 flag check failed, sending an empty refusal:', error)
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

export async function OPTIONS(): Promise<Response> {
  try {
    if (await isFeatureEnabled(HTPR_11436_OAUTH_RESOURCE_PREFLIGHT_FLAG, 0)) {
      return withOpenCors(new NextResponse(null, { status: 204 }), 'GET')
    }
  } catch (error) {
    console.warn('[OAuth Metadata] preflight flag check failed, sending the shorter header list:', error)
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  })
}
