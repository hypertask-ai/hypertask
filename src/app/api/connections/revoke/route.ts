import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { loadCurrentUser } from '@/lib/auth/currentUser'
import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { isValidUser } from '@/utils/edgeHelpers'
import { connectionRevokeSchema } from '@/lib/api/bodySchemas'
import prisma from '@/lib/prisma'
import jwt from 'jsonwebtoken'

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null)
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser((await cookies()).get('nookies_user')?.value)

    if (!isValid || !user || !user.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const requiredClientId = () =>
      NextResponse.json(
        { success: false, error: 'client_id is required' },
        { status: 400 }
      )
    const bodyResult = await readJsonBody<unknown>(request, {
      invalidJson: requiredClientId,
      invalidObject: requiredClientId,
    })
    if (!bodyResult.ok) return bodyResult.response
    const parsed = connectionRevokeSchema.safeParse(bodyResult.body)
    if (!parsed.success) return requiredClientId()
    const { client_id, agent_id } = parsed.data

    const client = await prisma.oAuthClient.findUnique({
      where: { client_id }
    })

    if (!client) {
      return NextResponse.json(
        { success: false, error: 'Client not found' },
        { status: 404 }
      )
    }

    await prisma.oAuthAuthorizationCode.deleteMany({
      where: {
        user_id: user.id,
        client_id: client_id,
        ...(typeof agent_id === 'string' && agent_id.trim().length > 0
          ? { agent_id: agent_id.trim() }
          : {}),
      }
    })

    await prisma.oAuthClientGrant.deleteMany({
      where: { user_id: user.id, client_id: client_id },
    })

    await prisma.user.update({
      where: { id: user.id },
      data: { mcpTokensRevokedAt: new Date() },
      select: { id: true },
    })

    let tokenRevoked = false
    const cookieStore = await cookies()
    const mcpTokenCookie = cookieStore.get('mcp_token')
    if (mcpTokenCookie?.value) {
      try {
        const decoded = jwt.decode(mcpTokenCookie.value, { complete: false }) as jwt.JwtPayload | null
        if (decoded?.jti && decoded.exp) {
          await prisma.revokedToken.upsert({
            where: { jti: decoded.jti },
            create: {
              jti: decoded.jti,
              user_id: user.id,
              revoked_at: new Date(),
              expires_at: new Date(decoded.exp * 1000),
            },
            update: {
              revoked_at: new Date(),
            },
            select: { jti: true },
          })
          tokenRevoked = true
        }
      } catch (error) {
        console.error('Error revoking MCP token:', error)
      }
    }

    const response = NextResponse.json({
      success: true,
      message: 'Connection revoked successfully',
      tokenRevoked,
    })

    if (tokenRevoked) {
      response.cookies.delete('mcp_token')
    }

    return response
  } catch (error) {
    console.error('Error revoking connection:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
