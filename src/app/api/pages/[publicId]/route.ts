import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { checkRestRateLimit } from '@/lib/api/rateLimit'
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'

import { isValidUser } from '@/utils/edgeHelpers'
import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { parsePositiveInt } from '@/lib/parsePositiveInt'
import { loadCurrentUser } from '@/lib/auth/currentUser'
import { storedPageContentType } from '@/utils/controllers/pages/standaloneContent'
import {
  getPage,
  PageArchivedError,
  PageConflictError,
  type PageContentType,
  type PageUpdateMode,
  updatePage,
} from '@/utils/controllers/pages/pageService'
import type { UserId } from '@/lib/ids'

type RouteContext = { params: Promise<{ publicId: string }> }

type UpdatePageBody = {
  title?: unknown
  content?: unknown
  content_type?: unknown
  mode?: unknown
  if_version?: unknown
  note?: unknown
}

const CONTENT_TYPES = ['markdown', 'html', 'html_canvas'] as const
const UPDATE_MODES = ['replace', 'append', 'prepend'] as const

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn('[pages/get] Could not load current user', error instanceof Error ? error.message : 'unknown')
      return null
    })

    let userId: UserId | number
    if (currentUser) {
      userId = currentUser.userId
    } else {
      const userCookie = (await cookies()).get('nookies_user')
      if (!userCookie?.value) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      const { isValid, user } = isValidUser(userCookie.value)
      if (!isValid || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      userId = user.id
    }

    const [limitedResult, paramsResult, standaloneResult] = await Promise.allSettled([
      currentUser ? checkRestRateLimit(currentUser.userId, 'read') : Promise.resolve(null),
      params,
      standalonePagesEnabled(userId),
    ])
    const limited = settledValue(limitedResult)
    if (limited) return limited

    const { publicId } = settledValue(paramsResult)
    const standaloneEnabled = settledValue(standaloneResult)
    const page = await getPage({ publicId, userId, standalonePagesEnabled: standaloneEnabled })
    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 })
    }

    return NextResponse.json({
      page: {
        publicId: page.publicId,
        id: page.id,
        title: page.title,
        contentHtml: page.contentHtml,
        version: page.version,
        projectId: page.projectId,
        taskId: page.taskId,
        task: page.task,
        linkedTasks: page.linkedTasks,
        subPages: page.subPages,
        updatedAt: page.updatedAt,
      },
    })
  } catch (error) {
    console.error('[Get Page] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn('[pages/update] Could not load current user', error instanceof Error ? error.message : 'unknown')
      return null
    })

    let userId: UserId | number
    if (currentUser) {
      userId = currentUser.userId
    } else {
      const userCookie = (await cookies()).get('nookies_user')
      if (!userCookie?.value) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      const { isValid, user } = isValidUser(userCookie.value)
      if (!isValid || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      userId = user.id
    }

    const [limitedResult, bodyResult, paramsResult, standaloneResult] = await Promise.allSettled([
      currentUser ? checkRestRateLimit(currentUser.userId, 'write') : Promise.resolve(null),
      readJsonBody<Record<string, unknown>>(request, {
        invalidJson: () => NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 }),
        invalidObject: () => NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 }),
      }),
      params,
      standalonePagesEnabled(userId),
    ])
    const limited = settledValue(limitedResult)
    if (limited) return limited

    const result = settledValue(bodyResult)
    if (!result.ok) return result.response
    const body = result.body as UpdatePageBody

    const hasTitle = body.title !== undefined
    const hasContent = body.content !== undefined

    if (!hasTitle && !hasContent) {
      return NextResponse.json(
        { error: 'title or content must be provided' },
        { status: 400 }
      )
    }

    if (hasTitle && typeof body.title !== 'string') {
      return NextResponse.json({ error: 'title must be a string' }, { status: 400 })
    }

    if (hasContent && typeof body.content !== 'string') {
      return NextResponse.json({ error: 'content must be a string' }, { status: 400 })
    }

    const contentType = body.content_type ?? 'html'
    if (hasContent && !CONTENT_TYPES.includes(contentType as PageContentType)) {
      return NextResponse.json(
        { error: 'content_type must be one of: markdown, html' },
        { status: 400 }
      )
    }

    const mode = body.mode ?? 'replace'
    if (hasContent && !UPDATE_MODES.includes(mode as PageUpdateMode)) {
      return NextResponse.json(
        { error: 'mode must be one of: replace, append, prepend' },
        { status: 400 }
      )
    }

    let ifVersion: number | undefined
    if (body.if_version !== undefined) {
      const parsedVersion = typeof body.if_version === 'number' ? parsePositiveInt(body.if_version, { safe: false, max: Infinity }) : null
      if (parsedVersion === null) {
        return NextResponse.json(
          { error: 'if_version must be a positive integer' },
          { status: 400 }
        )
      }
      ifVersion = parsedVersion
    }

    if (hasContent && body.note !== undefined && typeof body.note !== 'string') {
      return NextResponse.json({ error: 'note must be a string' }, { status: 400 })
    }

    const { publicId } = settledValue(paramsResult)
    const standaloneEnabled = settledValue(standaloneResult)
    const existingPage = await getPage({ publicId, userId, standalonePagesEnabled: standaloneEnabled })
    if (!existingPage) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 })
    }

    try {
      const page = await updatePage({
        id: existingPage.id,
        title: hasTitle ? body.title as string : undefined,
        content: hasContent ? body.content as string : undefined,
        contentType: hasContent
          ? await storedPageContentType({
              content: body.content as string,
              contentType: contentType as PageContentType,
            })
          : undefined,
        mode: mode as PageUpdateMode,
        ifVersion,
        note: typeof body.note === 'string' ? body.note : undefined,
        userId,
        agentId: null,
      })

      return NextResponse.json({
        page: {
          publicId: page.publicId,
          id: page.id,
          version: page.version,
        },
      })
    } catch (error) {
      if (error instanceof PageConflictError) {
        return NextResponse.json(
          {
            error: 'version_conflict',
            current_version: error.currentVersion,
            current_html: error.currentContent.html,
          },
          { status: 409 }
        )
      }
      if (error instanceof PageArchivedError) {
        return NextResponse.json({ error: 'page_archived' }, { status: 409 })
      }
      throw error
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('not found')) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 })
    }

    console.error('[Update Page] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
