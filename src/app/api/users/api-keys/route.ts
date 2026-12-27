import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import prisma from '@/lib/prisma'
import {
  activeApiKeyWhere,
  generateApiKey,
  resolveApiKeyExpiry,
} from '@/lib/apiKeys'
import { apiKeySelect, getApiKeyOwnerFromCookies } from '@/lib/apiKeyAccess'

export const runtime = 'nodejs'

const MAX_ACTIVE_API_KEYS = 10

const createApiKeySchema = z.object({
  name: z.string(),
  expiresInDays: z.number().nullable().optional(),
})

export async function GET(_request: NextRequest) {
  try {
    const user = await getApiKeyOwnerFromCookies()
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const apiKeys = await prisma.apiKey.findMany({
      where: { userId: user.id },
      select: apiKeySelect,
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json({
      success: true,
      apiKeys,
    })
  } catch (error) {
    console.error('Error listing API keys:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getApiKeyOwnerFromCookies()
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const parsed = createApiKeySchema.safeParse(
      await request.json().catch((error: unknown) => {
        console.warn('[api-keys] invalid JSON body', { errorName: error instanceof Error ? error.name : 'unknown' })
        return null
      })
    )
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'name and expiresInDays must be valid' },
        { status: 400 }
      )
    }

    const name = parsed.data.name.trim()
    if (!name) {
      return NextResponse.json(
        { success: false, error: 'name is required' },
        { status: 400 }
      )
    }

    const expiry = resolveApiKeyExpiry(parsed.data.expiresInDays ?? null)
    if (!expiry.ok) {
      return NextResponse.json(
        { success: false, error: expiry.error },
        { status: 400 }
      )
    }

    const activeCount = await prisma.apiKey.count({
      where: {
        userId: user.id,
        ...activeApiKeyWhere(),
      },
    })

    if (activeCount >= MAX_ACTIVE_API_KEYS) {
      return NextResponse.json(
        { success: false, error: 'Maximum active API keys reached' },
        { status: 400 }
      )
    }

    const generated = generateApiKey()
    const apiKey = await prisma.apiKey.create({
      data: {
        userId: user.id,
        name,
        keyHash: generated.keyHash,
        keyPrefix: generated.keyPrefix,
        expiresAt: expiry.expiresAt,
      },
      select: apiKeySelect,
    })

    return NextResponse.json({
      success: true,
      apiKey: {
        ...apiKey,
        key: generated.key,
      },
    })
  } catch (error) {
    console.error('Error creating API key:', error)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    )
  }
}
