import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import prisma from '@/lib/prisma'
import { API_KEY_MAX_EXPIRY_DAYS, resolveApiKeyExpiry } from '@/lib/apiKeys'
import { apiKeySelect, getApiKeyOwnerFromCookies } from '@/lib/apiKeyAccess'

export const runtime = 'nodejs'

const updateApiKeySchema = z.object({
  expiresInDays: z
    .number()
    .int()
    .min(1)
    .max(API_KEY_MAX_EXPIRY_DAYS)
    .nullable(),
})

const EXPIRY_ERROR = `expiresInDays must be a whole number of days between 1 and ${API_KEY_MAX_EXPIRY_DAYS}`

export async function DELETE(
  _request: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const params = await props.params
    const user = await getApiKeyOwnerFromCookies()
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const apiKey = await prisma.apiKey.findFirst({
      where: {
        id: params.id,
        userId: user.id,
      },
      select: apiKeySelect,
    })

    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: 'API key not found' },
        { status: 404 }
      )
    }

    if (apiKey.revokedAt) {
      return NextResponse.json({
        success: true,
        apiKey,
      })
    }

    const updated = await prisma.apiKey.updateManyAndReturn({
      where: { id: apiKey.id, revokedAt: null },
      data: { revokedAt: new Date() },
      select: apiKeySelect,
    })

    const revokedApiKey = updated.length === 0
      ? await prisma.apiKey.findUnique({
          where: { id: apiKey.id },
          select: apiKeySelect,
        })
      : updated[0]

    return NextResponse.json({
      success: true,
      apiKey: revokedApiKey,
    })
  } catch (error) {
    console.error('Error revoking API key:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  request: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const params = await props.params
    const user = await getApiKeyOwnerFromCookies()
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const raw: unknown = await request.json().catch((error: unknown) => {
      console.warn('[api-keys] invalid JSON body', { errorName: error instanceof Error ? error.name : 'unknown' })
      return null
    })
    const parsed = updateApiKeySchema.safeParse(raw)
    if (!parsed.success) {
      const missingKey =
        typeof raw === 'object' &&
        raw !== null &&
        !Array.isArray(raw) &&
        !('expiresInDays' in raw)
      return NextResponse.json(
        {
          success: false,
          error: missingKey ? 'expiresInDays is required' : EXPIRY_ERROR,
        },
        { status: 400 }
      )
    }

    const expiry = resolveApiKeyExpiry(parsed.data.expiresInDays)
    if (!expiry.ok) {
      return NextResponse.json(
        { success: false, error: expiry.error },
        { status: 400 }
      )
    }

    const apiKey = await prisma.apiKey.findFirst({
      where: { id: params.id, userId: user.id },
      select: apiKeySelect,
    })

    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: 'API key not found' },
        { status: 404 }
      )
    }

    if (apiKey.revokedAt) {
      return NextResponse.json(
        { success: false, error: 'Revoked keys cannot be updated' },
        { status: 400 }
      )
    }

    const updated = await prisma.apiKey.updateManyAndReturn({
      where: { id: apiKey.id, revokedAt: null },
      data: { expiresAt: expiry.expiresAt },
      select: apiKeySelect,
    })

    if (updated.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Revoked keys cannot be updated' },
        { status: 400 }
      )
    }

    return NextResponse.json({ success: true, apiKey: updated[0] })
  } catch (error) {
    console.error('Error updating API key:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
