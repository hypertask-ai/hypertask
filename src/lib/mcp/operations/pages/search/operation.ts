import { internalServerProblem } from '@/lib/api/problemDetails'
import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { standalonePagesEnabled } from '@/utils/controllers/pages/standalonePagesEnabled'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server'

import prisma from '@/lib/prisma'
import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { buildFieldError } from '@/lib/mcp/fieldError'
import { searchPages } from '@/utils/controllers/pages/pageService'
import { readQueryParams } from '@/lib/mcp/registry/list-fields'
import { pagesSearchOperation } from '@/lib/mcp/registry/pages'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const ctx = await validateMcpAuth(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const rateLimited = await checkMcpRateLimit(request)
    if (rateLimited) return rateLimited

    const { restRequest, queryMaxLength, snippetLength } = pagesSearchOperation
    const input = restRequest.safeParse(readQueryParams(restRequest, request.nextUrl.searchParams))
    if (!input.success) {
      const tooLong = input.error.issues[0].code === 'too_big'
      return NextResponse.json(
        tooLong
          ? buildFieldError('invalid_field', 'q', `Search query must be ${queryMaxLength} characters or less`)
          : buildFieldError('missing_field', 'q', 'Search query q is required'),
        { status: 400 }
      )
    }
    const { q: query } = input.data

    const projects = await prisma.project.findMany({
      where: {
        status: 'Normal',
        ...getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope),
      },
      select: { id: true },
    })

    const matches = await searchPages({
      query,
      projectIds: projects.map((project) => project.id),
      userId: ctx.user.id,
      standalonePagesEnabled: await standalonePagesEnabled(ctx.user.id),
      agentId: ctx.agentId, teamScope: ctx.teamScope,
    })

    const pages = matches.map(({ contentText, ...page }) => ({
      ...page,
      snippet: contentText.trim().slice(0, snippetLength),
    }))

    return NextResponse.json({ pages })
  } catch (error) {
    reportMcpOperationCrash(request, error)
    return internalServerProblem(error, request)
  }

  })(request)
}
