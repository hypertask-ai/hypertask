import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'
import { createUnauthorizedResponse } from '@/lib/mcp/auth'
import { userProfileUpdateOperation, type UserProfileResponse } from '@/lib/mcp/registry/user'
import {
  ProfileValidationError,
  updateOwnProfile,
} from '@/utils/controllers/users/updateOwnProfile'

function validationError(message: string, field: string, code: string) {
  return NextResponse.json(
    {
      success: false,
      error: 'Validation error',
      message,
      details: { field, code },
    },
    { status: 400 }
  )
}

export async function PATCH(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {

  try {
    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited
    const ctx = await validateMcpAuth(request)

    if (!ctx) {
      return createUnauthorizedResponse(
        'Invalid or missing authentication token.',
        'invalid_token'
      )
    }

    if (ctx.agentId) {
      return NextResponse.json(
        {
          success: false,
          error: 'Agent tokens cannot modify the human account profile',
          details: { field: 'auth', code: 'agent_forbidden' },
        },
        { status: 403 }
      )
    }

    const user = ctx.user

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return validationError('Invalid request body', 'body', 'invalid_json')
    }

    const parsed = userProfileUpdateOperation.restRequest.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return validationError(
        issue?.message ?? 'Invalid request body',
        String(issue?.path[0] ?? 'body'),
        issue?.code === 'custom' ? 'no_fields_provided' : 'invalid_type'
      )
    }

    let updatedUser
    try {
      updatedUser = await updateOwnProfile(user.id, {
        displayName: parsed.data.displayName,
        photoURL: parsed.data.photoURL,
      })
    } catch (error) {
      if (error instanceof ProfileValidationError) {
        return validationError(error.message, error.field, error.code)
      }
      throw error
    }
    if (!updatedUser) {
      return createUnauthorizedResponse('User not found.', 'invalid_token')
    }

    return NextResponse.json({
      success: true,
      user: {
        id: updatedUser.id,
        email: user.email,
        displayName: updatedUser.displayName,
        photoURL: updatedUser.photoURL,
      },
    } satisfies UserProfileResponse)
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    reportMcpOperationCrash(request, error)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
      },
      { status: 500 }
    )
  }

  })(request)
}
