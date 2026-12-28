import { NextResponse } from 'next/server'
import { FEATURE_FLAG_OWNER_USER_ID, isFeatureEnabled, isFeatureEnabledForEveryone } from '@/lib/flags'
import { HTPR_10709_MCP_OAUTH_REFRESH_FLAG } from '@/lib/flags/definitions/htpr-10709-mcp-oauth-refresh'
import { HTPR_11067_OAUTH_METADATA_EVERYONE_FLAG } from '@/lib/flags/definitions/htpr-11067-oauth-metadata-everyone'
import { HTPR_11241_OAUTH_METADATA_CORS_FLAG } from '@/lib/flags/definitions/htpr-11241-oauth-metadata-cors'
import { HTPR_11255_OAUTH_DISCOVERY_405_FLAG } from '@/lib/flags/definitions/htpr-11255-oauth-discovery-405'
import { methodNotAllowedProblem } from '@/lib/api/methodNotAllowedProblem'
import { withOpenCors } from '@/lib/net/publicFormEndpoint'

export const dynamic = 'force-dynamic'

const ALLOWED_METHODS = 'GET, HEAD, OPTIONS'

const OAUTH_ISSUER = process.env.JWT_ISSUER || 'https://app.hypertask.ai'
const BASE_URL = process.env.NEXT_PUBLIC_BASEURL || OAUTH_ISSUER

async function supportedGrantTypes(): Promise<string[]> {
  try {
    const enforceEveryone = await isFeatureEnabled(HTPR_11067_OAUTH_METADATA_EVERYONE_FLAG, 0)
    const refreshEnabled = enforceEveryone
      ? await isFeatureEnabledForEveryone(HTPR_10709_MCP_OAUTH_REFRESH_FLAG)
      : await isFeatureEnabled(HTPR_10709_MCP_OAUTH_REFRESH_FLAG, FEATURE_FLAG_OWNER_USER_ID)
    if (refreshEnabled) {
      return ['authorization_code', 'refresh_token']
    }
  } catch (error) {
    console.warn('[OAuth Metadata] refresh flag check failed, omitting refresh_token:', error)
  }
  return ['authorization_code']
}

async function withDiscoveryCors(response: NextResponse): Promise<NextResponse> {
  try {
    if (await isFeatureEnabled(HTPR_11241_OAUTH_METADATA_CORS_FLAG, 0)) {
      return withOpenCors(response, 'GET')
    }
  } catch (error) {
    console.warn('[OAuth Metadata] CORS flag check failed, omitting CORS headers:', error)
  }
  return response
}

export async function OPTIONS() {
  return withDiscoveryCors(new NextResponse(null, { status: 204, headers: { Allow: ALLOWED_METHODS } }))
}

async function refuseMethod(request: Request): Promise<NextResponse> {
  try {
    if (await isFeatureEnabled(HTPR_11255_OAUTH_DISCOVERY_405_FLAG, 0)) {
      return await withDiscoveryCors(methodNotAllowedProblem(request, ALLOWED_METHODS))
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

export async function GET() {
  const metadata = {
    issuer: OAUTH_ISSUER,
    authorization_endpoint: `${BASE_URL}/oauth/authorize`,
    token_endpoint: `${BASE_URL}/oauth/token`,
    registration_endpoint: `${BASE_URL}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: await supportedGrantTypes(),
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['mcp:full'],
  }

  return withDiscoveryCors(NextResponse.json(metadata, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  }))
}
