import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { Prisma } from '@prisma/client'

import { RefusalError } from '@/lib/api/refusalError'
import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import {
  convertToPlain,
  deletePageFromTurbopuffer,
  upsertPageToTurbopuffer,
} from '@/utils/controllers/turbopuffer/turbopufferHelper'
import { markdownToHtml } from '@/utils/helperFunctions/markdownToHtml'
import { sanitizeRichHtml } from '@/utils/helperFunctions/sanitizeRichHtml'
import { decodeHtmlCanvas, extractCanvasText, wrapHtmlCanvas } from './htmlCanvas'

function pageNotFound(field: string, message: string) {
  return new RefusalError({ status: 404, reason: 'not_found', field, message })
}

export type PageContentType = 'html' | 'markdown' | 'html_canvas'
export type PageUpdateMode = 'replace' | 'append' | 'prepend'

export class PageConflictError extends Error {
  readonly currentVersion: number
  readonly currentContent: { html: string; text: string }

  constructor(currentVersion: number, currentContent: { html: string; text: string }) {
    super(`Page version conflict: current version is ${currentVersion}`)
    this.name = 'PageConflictError'
    this.currentVersion = currentVersion
    this.currentContent = currentContent
  }
}

export class PageArchivedError extends Error {
  constructor(pageId: number) {
    super(`Page with ID ${pageId} is archived`)
    this.name = 'PageArchivedError'
  }
}

export function renderPageContent({
  content,
  contentType,
}: {
  content: string
  contentType: PageContentType
}): { html: string; text: string } {
  if (contentType === 'html_canvas') {
    return {
      html: sanitizeRichHtml(wrapHtmlCanvas(content)),
      text: extractCanvasText(content),
    }
  }

  const rendered = contentType === 'markdown' ? markdownToHtml(content) : content
  const html = sanitizeRichHtml(rendered)
  return { html, text: convertToPlain(html) }
}

function mergePageContent({
  currentHtml,
  content,
  contentType,
  mode,
}: {
  currentHtml: string
  content: string
  contentType: PageContentType
  mode: PageUpdateMode
}) {
  const incoming = renderPageContent({ content, contentType })
  if (mode === 'replace') return incoming

  const mergedHtml = mode === 'append'
    ? `${currentHtml}${incoming.html}`
    : `${incoming.html}${currentHtml}`

  return renderPageContent({ content: mergedHtml, contentType: 'html' })
}

type PageSnapshot = {
  id: number
  title: string
  contentHtml: string
  contentText: string
  version: number
}

function createPageSnapshot(
  tx: Prisma.TransactionClient,
  page: PageSnapshot,
  {
    userId,
    agentId,
    note,
  }: {
    userId: number
    agentId?: string | null
    note?: string | null
  }
) {
  return tx.docVersion.create({
    data: {
      entityType: 'page',
      entityId: page.id,
      version: page.version,
      contentHtml: page.contentHtml,
      contentText: page.contentText,
      title: page.title,
      authorId: userId,
      agentId: agentId ?? null,
      note: note ?? null,
    },
    select: { id: true },
  })
}

async function writePageWithSnapshot(
  tx: Prisma.TransactionClient,
  current: PageSnapshot,
  snapshot: Parameters<typeof createPageSnapshot>[2],
  data: Prisma.PageUpdateInput
) {
  const [snapshotResult, updateResult] = await Promise.allSettled([
    (async () => createPageSnapshot(tx, current, snapshot))(),
    (async () => tx.page.update({ where: { id: current.id }, data }))(),
  ])
  if (snapshotResult.status === 'rejected') throw snapshotResult.reason
  if (updateResult.status === 'rejected') throw updateResult.reason
  return updateResult.value
}

function queuePageUpsert(pageId: number) {
  void upsertPageToTurbopuffer(pageId).catch((error) => {
    console.error('turbopuffer page indexing failed:', error)
  })
}

function queuePageDelete(pageId: number) {
  void deletePageFromTurbopuffer(pageId).catch((error) => {
    console.error('turbopuffer page deletion failed:', error)
  })
}

export async function createPage({
  taskId,
  projectId,
  title,
  content,
  contentType,
  parentPageId,
  userId,
  agentId,
  teamScope,
}: {
  taskId?: number
  projectId?: number
  title?: string
  content: string
  contentType: PageContentType
  parentPageId?: number | null
  userId: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
}) {
  const rendered = renderPageContent({ content, contentType })

  const page = await prisma.$transaction(async (tx) => {
    if (taskId !== undefined) {
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${taskId} FOR UPDATE`
    }
    const task = taskId === undefined ? null : await tx.task.findFirst({
      where: { id: taskId, project: { status: 'Normal', ...getProjectWhere(userId, agentId, teamScope) } },
      select: { id: true, projectId: true },
    })
    if (taskId !== undefined && !task) throw pageNotFound('task_id', `Task with ID ${taskId} not found`)
    const owningProjectId = task?.projectId ?? projectId
    if (owningProjectId === undefined) throw new Error('Page requires a board')
    if (teamScope != null && !await tx.project.findFirst({
      where: { id: owningProjectId, ...getProjectWhere(userId, agentId, teamScope) }, select: { id: true },
    })) throw pageNotFound('project_id', 'Page board not found or access denied')

    if (parentPageId != null) {
      const parentPage = await tx.page.findFirst({
        where: {
          id: parentPageId,
          projectId: owningProjectId,
          ...(taskId === undefined ? {} : { OR: [{ taskId }, { links: { some: { taskId, removedAt: null } } }] }),
        },
        select: { id: true },
      })
      if (!parentPage) {
        throw pageNotFound('parent_page_id', `Parent page with ID ${parentPageId} not found in board ${owningProjectId}`)
      }
    }

    return tx.page.create({
      data: {
        ...(title === undefined ? {} : { title }),
        contentHtml: rendered.html,
        contentText: rendered.text,
        taskId: taskId ?? null,
        ...(taskId === undefined ? {} : {
          links: { create: { taskId, createdById: userId, agentId: agentId ?? null } },
        }),
        parentPageId: parentPageId ?? null,
        projectId: owningProjectId,
        createdById: userId,
        agentId: agentId ?? null,
      },
    })
  })

  queuePageUpsert(page.id)
  return page
}

type GetPageArgs =
  | { publicId: string; id?: never }
  | { id: number; publicId?: never }

const pageTaskSelect = {
  id: true,
  ticketNumber: true,
  title: true,
  projectId: true,
  uniqueIndex: true,
} as const

export async function getPage(args: GetPageArgs & { userId?: number; agentId?: string | null; teamScope?: AgentTokenTeamScope | null; standalonePagesEnabled?: boolean }) {
  const where = 'id' in args
    ? { id: args.id }
    : { publicId: args.publicId }
  const taskWhere: Prisma.TaskWhereInput = {
    status: { not: 'Deleted' },
    project: {
      status: 'Normal',
      ...(args.userId === undefined ? {} : getProjectWhere(args.userId, args.agentId, args.teamScope)),
    },
  }

  const page = await prisma.page.findUnique({
    relationLoadStrategy: 'join',
    where: {
      ...where,
      ...(args.standalonePagesEnabled === false ? { taskId: { not: null } } : {}),
      ...(args.userId === undefined ? {} : {
        project: { status: 'Normal', ...getProjectWhere(args.userId, args.agentId, args.teamScope) },
      }),
    },
    include: {
      task: { where: taskWhere, select: pageTaskSelect },
      links: {
        where: { removedAt: null, task: taskWhere },
        select: { task: { select: pageTaskSelect } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
      subPages: {
        where: { archived: false, ...(args.standalonePagesEnabled === false ? { taskId: { not: null } } : {}) },
        select: { id: true, title: true, publicId: true, projectId: true },
      },
    },
  })
  if (!page) return null
  const { links, subPages, ...visiblePage } = page
  const linkedTasks = args.standalonePagesEnabled === false
    ? (page.task ? [page.task] : [])
    : links.map(({ task }) => task)
  return {
    ...visiblePage,
    task: linkedTasks[0] ?? null,
    taskId: page.task?.id ?? null,
    linkedTasks,
    subPages: subPages.filter((child) => child.projectId === page.projectId)
      .map(({ projectId: _projectId, ...child }) => child),
  }
}

export async function updatePage({
  id,
  title,
  content,
  contentType,
  mode = 'replace',
  ifVersion,
  note,
  userId,
  agentId,
  teamScope,
}: {
  id: number
  title?: string
  content?: string
  contentType?: PageContentType
  mode?: PageUpdateMode
  ifVersion?: number
  note?: string | null
  userId: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
}) {
  if (title === undefined && content === undefined) {
    throw new Error('Page update requires title or content')
  }

  const page = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Page" WHERE id = ${id} FOR UPDATE`
    const current = await tx.page.findUnique({ where: { id, ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }) } })
    if (!current) throw new Error(`Page with ID ${id} not found`)
    if (current.archived) throw new PageArchivedError(id)

    if (ifVersion !== undefined && ifVersion !== current.version) {
      throw new PageConflictError(current.version, {
        html: current.contentHtml,
        text: current.contentText,
      })
    }

    const nextContent = content === undefined
      ? null
      : mergePageContent({
          currentHtml: current.contentHtml,
          content,
          contentType: contentType ?? (
            decodeHtmlCanvas(current.contentHtml) !== null ? 'html_canvas' : 'markdown'
          ),
          mode,
        })

    const [, updatedRows] = await Promise.all([
      createPageSnapshot(tx, current, { userId, agentId, note }),
      tx.page.updateManyAndReturn({
        where: { id, version: current.version },
        data: {
          ...(title === undefined ? {} : { title }),
          ...(nextContent === null
            ? {}
            : {
                contentHtml: nextContent.html,
                contentText: nextContent.text,
              }),
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      }),
    ])
    if (updatedRows.length === 0) {
      const fresh = await tx.page.findUnique({ where: { id }, select: { version: true, contentHtml: true, contentText: true } })
      throw new PageConflictError(fresh?.version ?? current.version, {
        html: fresh?.contentHtml ?? current.contentHtml,
        text: fresh?.contentText ?? current.contentText,
      })
    }

    return updatedRows[0]
  })

  queuePageUpsert(page.id)
  return page
}

export async function listPages({
  taskId,
  projectId,
  userId,
  agentId,
  teamScope,
  standalonePagesEnabled = true,
  archived = false,
  query,
}: {
  taskId?: number
  projectId?: number
  userId?: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
  standalonePagesEnabled?: boolean
  archived?: boolean
  query?: string
}) {
  const taskWhere: Prisma.TaskWhereInput = {
    status: { not: 'Deleted' },
    project: {
      status: 'Normal',
      ...(userId === undefined ? {} : getProjectWhere(userId, agentId, teamScope)),
    },
  }
  const baseListSelect = {
    id: true,
    publicId: true,
    title: true,
    parentPageId: true,
    parentPage: { select: { projectId: true } },
    projectId: true,
    project: { select: { id: true, title: true } },
    updatedAt: true,
  } satisfies Prisma.PageSelect
  const listSelect = {
    ...baseListSelect,
    ...(standalonePagesEnabled
      ? {
          links: {
            where: { removedAt: null, task: taskWhere },
            select: { task: { select: pageTaskSelect } },
            orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
          },
        }
      : {
          task: { where: taskWhere, select: pageTaskSelect },
        }),
  } satisfies Prisma.PageSelect
  const accessWhere: Prisma.PageWhereInput = {
    archived,
    ...(standalonePagesEnabled
      ? (taskId === undefined ? {} : { links: { some: { taskId, removedAt: null } } })
      : { taskId: taskId ?? { not: null } }),
    ...(projectId === undefined ? {} : { projectId }),
    project: { status: 'Normal', ...(userId === undefined ? {} : getProjectWhere(userId, agentId, teamScope)) },
  }
  type ListedTask = Prisma.TaskGetPayload<{ select: typeof pageTaskSelect }>
  type ListedPage = Prisma.PageGetPayload<{ select: typeof baseListSelect }> & {
    links?: { task: ListedTask }[]
    task?: ListedTask | null
  }
  const toListed = (pages: ListedPage[]) => pages.map(({ links, task, parentPage, ...page }) => {
    const linkedTasks = standalonePagesEnabled ? (links ?? []).map(({ task: linked }) => linked) : (task ? [task] : [])
    return { ...page, parentPageId: parentPage?.projectId === page.projectId ? page.parentPageId : null, linkedTasks }
  })
  const trimmedQuery = query?.trim() ?? ''
  if (!trimmedQuery) {
    const pages = await prisma.page.findMany({ relationLoadStrategy: 'join', where: accessWhere, select: listSelect, orderBy: { updatedAt: 'desc' } })
    return toListed(pages)
  }

  const [literalMatches, rankedIds] = await Promise.all([
    prisma.page.findMany({
      relationLoadStrategy: 'join',
      where: {
        ...accessWhere,
        OR: [
          { title: { contains: trimmedQuery, mode: 'insensitive' } },
          { contentText: { contains: trimmedQuery, mode: 'insensitive' } },
        ],
      },
      select: listSelect,
      orderBy: { updatedAt: 'desc' },
    }),
    userId === undefined
      ? Promise.resolve<number[]>([])
      : listedIndexedPageIds(trimmedQuery, projectId, userId, agentId, teamScope),
  ])
  if (rankedIds.length === 0) return toListed(literalMatches)

  const literalMatchIds = new Set(literalMatches.map((page) => page.id))
  const missingRankedIds = rankedIds.filter((id) => !literalMatchIds.has(id))
  if (literalMatches.length >= PAGE_SEARCH_RESULT_LIMIT || missingRankedIds.length === 0) return toListed(literalMatches.slice(0, PAGE_SEARCH_RESULT_LIMIT))

  const rankedPages = await prisma.page.findMany({
    relationLoadStrategy: 'join',
    where: { ...accessWhere, id: { in: missingRankedIds } },
    select: listSelect,
  })
  const rankById = new Map(rankedIds.map((id, rank) => [id, rank]))
  const ordered = [
    ...literalMatches,
    ...rankedPages.sort((left, right) => (rankById.get(left.id) ?? rankedIds.length) - (rankById.get(right.id) ?? rankedIds.length)),
  ]
  const seen = new Set<number>()
  return toListed(ordered
    .filter((page) => {
      if (seen.has(page.id)) return false
      seen.add(page.id)
      return true
    })
    .slice(0, PAGE_SEARCH_RESULT_LIMIT))
}

const PAGE_SEARCH_RESULT_LIMIT = 50

async function indexedPageIds(query: string, projectIds: number[], userId: number) {
  const { searchPagesInTurbopuffer } = await import('@/utils/controllers/turbopuffer/pageSearch')
  const rows = await searchPagesInTurbopuffer({ searchQuery: query, projectIds, userId })
  return [...new Set(rows
    .map((row) => Number(row.id))
    .filter((id) => Number.isSafeInteger(id) && id > 0))]
}

async function listedIndexedPageIds(
  query: string,
  projectId: number | undefined,
  userId: number,
  agentId: string | null | undefined,
  teamScope: AgentTokenTeamScope | null | undefined
) {
  return indexedPageIds(query, await indexedProjectIds(projectId, userId, agentId, teamScope), userId)
}

async function indexedProjectIds(
  projectId: number | undefined,
  userId: number,
  agentId: string | null | undefined,
  teamScope: AgentTokenTeamScope | null | undefined
) {
  if (projectId !== undefined) return [projectId]
  const projects = await prisma.project.findMany({
    where: { status: 'Normal', ...getProjectWhere(userId, agentId, teamScope) },
    select: { id: true },
  })
  return projects.map((project) => project.id)
}

export async function searchPages({
  query,
  projectIds,
  userId,
  agentId,
  teamScope,
  standalonePagesEnabled = true,
}: {
  query: string
  projectIds: number[]
  userId?: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
  standalonePagesEnabled?: boolean
}) {
  const normalizedQuery = query.trim()
  if (!normalizedQuery || projectIds.length === 0) return []

  const accessiblePage = {
    archived: false,
    ...(standalonePagesEnabled ? {} : { taskId: { not: null } }),
    projectId: { in: projectIds },
    project: { status: 'Normal', ...(userId === undefined ? {} : getProjectWhere(userId, agentId, teamScope)) },
  } satisfies Prisma.PageWhereInput
  const literalWhere: Prisma.PageWhereInput = {
    ...accessiblePage,
    OR: [
      { title: { contains: normalizedQuery, mode: 'insensitive' } },
      { contentText: { contains: normalizedQuery, mode: 'insensitive' } },
    ],
  }
  const select = {
    id: true,
    publicId: true,
    title: true,
    contentText: true,
    projectId: true,
    task: {
      where: {
        status: { not: 'Deleted' as const },
        project: { status: 'Normal' as const, ...(userId === undefined
          ? { id: { in: projectIds } }
          : getProjectWhere(userId, agentId, teamScope)) },
      },
      select: { id: true },
    },
    parentPageId: true,
    updatedAt: true,
  } satisfies Prisma.PageSelect
  const toResult = ({ task, ...page }: Prisma.PageGetPayload<{ select: typeof select }>) => ({ ...page, taskId: task?.id ?? null })
  const [literalMatches, rankedIds] = await Promise.all([
    prisma.page.findMany({ relationLoadStrategy: 'join', where: literalWhere, select, orderBy: { updatedAt: 'desc' } }),
    userId === undefined
      ? Promise.resolve<number[]>([])
      : indexedPageIds(normalizedQuery, projectIds, userId),
  ])
  if (rankedIds.length === 0) return literalMatches.map(toResult)

  const literalMatchIds = new Set(literalMatches.map((page) => page.id))
  const missingRankedIds = rankedIds.filter((id) => !literalMatchIds.has(id))
  if (literalMatches.length >= PAGE_SEARCH_RESULT_LIMIT || missingRankedIds.length === 0) return literalMatches.slice(0, PAGE_SEARCH_RESULT_LIMIT).map(toResult)

  const rankedPages = await prisma.page.findMany({ relationLoadStrategy: 'join', where: { ...accessiblePage, id: { in: missingRankedIds } }, select })
  const rankById = new Map(rankedIds.map((id, rank) => [id, rank]))
  const ordered = [
    ...literalMatches,
    ...rankedPages.sort((left, right) => (rankById.get(left.id) ?? rankedIds.length) - (rankById.get(right.id) ?? rankedIds.length)),
  ]
  const seen = new Set<number>()
  return ordered
    .filter((page) => {
      if (seen.has(page.id)) return false
      seen.add(page.id)
      return true
    })
    .slice(0, PAGE_SEARCH_RESULT_LIMIT)
    .map(toResult)
}

export async function listPageVersions({ pageId, userId, agentId, teamScope }: {
  pageId: number
  userId?: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
}) {
  const readVersions = (tx: Pick<Prisma.TransactionClient, 'docVersion'>) => tx.docVersion.findMany({
    where: { entityType: 'page', entityId: pageId },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  })
  if (teamScope == null) return readVersions(prisma)
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Page" WHERE id = ${pageId} FOR UPDATE`
    if (userId === undefined || !await tx.page.findUnique({
      where: { id: pageId, project: getProjectWhere(userId, agentId, teamScope) }, select: { id: true },
    })) throw new Error('Page not found or access denied')
    return readVersions(tx)
  })
}

export async function restorePageVersion({
  pageId,
  versionId,
  userId,
  agentId,
  teamScope,
}: {
  pageId: number
  versionId: number
  userId: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
}) {
  const page = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Page" WHERE id = ${pageId} FOR UPDATE`
    const [current, version] = await Promise.all([
      tx.page.findUnique({ where: { id: pageId, ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }) } }),
      tx.docVersion.findFirst({
        where: {
          id: versionId,
          entityType: 'page',
          entityId: pageId,
        },
        select: { version: true, title: true, contentHtml: true, contentText: true },
      }),
    ])

    if (!current) throw new Error(`Page with ID ${pageId} not found`)
    if (current.archived) throw new PageArchivedError(pageId)
    if (!version) {
      throw new Error(`Page version with ID ${versionId} not found for page ${pageId}`)
    }

    return writePageWithSnapshot(tx, current, {
      userId,
      agentId,
      note: `Restored from page version ${version.version}`,
    }, {
      title: version.title ?? current.title,
      contentHtml: version.contentHtml,
      contentText: version.contentText,
      version: { increment: 1 },
      updatedAt: new Date(),
    })
  })

  queuePageUpsert(page.id)
  return page
}

export async function archivePage({
  id,
  userId,
  agentId,
  teamScope,
}: {
  id: number
  userId: number
  agentId?: string | null
  teamScope?: AgentTokenTeamScope | null
}) {
  const page = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Page" WHERE id = ${id} FOR UPDATE`
    const current = await tx.page.findUnique({ where: { id, ...(teamScope == null ? {} : { project: getProjectWhere(userId, agentId, teamScope) }) } })
    if (!current) throw new Error(`Page with ID ${id} not found`)
    if (current.archived) return current

    return writePageWithSnapshot(tx, current, {
      userId,
      agentId,
      note: 'Archived page',
    }, {
      archived: true,
      version: { increment: 1 },
      updatedAt: new Date(),
    })
  })

  queuePageDelete(page.id)
  return page
}
