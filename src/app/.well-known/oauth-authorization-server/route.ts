import { NextResponse } from 'next/server'
import { FEATURE_FLAG_OWNER_USER_ID, isFeatureEnabled, isFeatureEnabledForEveryone } from '@/lib/flags'
import { HTPR_10709_MCP_OAUTH_REFRESH_FLAG } from '@/lib/flags/definitions/htpr-10709-mcp-oauth-refresh'
import { HTPR_11067_OAUTH_METADATA_EVERYONE_FLAG } from '@/lib/flags/definitions/htpr-11067-oauth-metadata-everyone'
import { HTPR_11241_OAUTH_METADATA_CORS_FLAG } from '@/lib/flags/definitions/htpr-11241-oauth-metadata-cors'
import { openCorsPreflight, withOpenCors } from '@/lib/net/publicFormEndpoint'

export const dynamic = 'force-dynamic'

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

async function openCorsEnabled(): Promise<boolean> {
  try {
    return await isFeatureEnabled(HTPR_11241_OAUTH_METADATA_CORS_FLAG, 0)
  } catch (error) {
    console.warn('[OAuth Metadata] CORS flag check failed, keeping open CORS:', error)
    return true
  }
}

export async function OPTIONS() {
  if (await openCorsEnabled()) return openCorsPreflight('GET')
  return new Response(null, { status: 204, headers: { Allow: 'GET, HEAD, OPTIONS' } })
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

  const response = NextResponse.json(metadata, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  })
  if (await openCorsEnabled()) return withOpenCors(response, 'GET')
  return response
}
