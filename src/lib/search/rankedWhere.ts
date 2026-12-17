import { searchPreviewText } from '@/utils/controllers/turbopuffer/turbopufferHelper'
import { Prisma } from '@prisma/client'
import prisma from '@/lib/prisma'
import { searchComments, searchTasks } from '@/utils/controllers/turbopuffer/turbopufferHelper'
import { commentHasPhrases, commenterWhere, resultKinds, searchFilterWhere } from './filters'
import type { ParsedSearch } from './operators'

function hasSoleKey(value: unknown, key: string): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.keys(value).length === 1 && key in value
}

function isPositiveCommentsSome(value: unknown) {
  if (!hasSoleKey(value, 'comments')) return false
  const comments = value.comments
  return typeof comments === 'object' && comments !== null && Object.keys(comments).length === 1 && 'some' in comments
}

function stripPositiveCommentWhere(where: Prisma.TaskWhereInput): Prisma.TaskWhereInput {
  if (!Array.isArray(where.AND)) return where
  return {
    ...where,
    AND: where.AND.filter((entry) => {
      if (!hasSoleKey(entry, 'OR')) return true
      const or = entry.OR
      return !(Array.isArray(or) && or.length > 0 && or.every(isPositiveCommentsSome))
    }),
  }
}

function escapeLikePattern(value: string) {
  return value.replace(/[\\%_]/g, '\\$&')
}

export async function rankedSearchWhere(
  parsed: ParsedSearch,
  projectIds: number[],
  status: 'Normal' | 'Archive' | null,
  limit = 50,
  extraWhere: Prisma.TaskWhereInput = {},
  cursorId?: number | null,
  scanAll = false,
  taskOrderBy?: Prisma.TaskOrderByWithRelationInput[],
  personAssignmentFilter = false,
) {
  const where = await searchFilterWhere(parsed, projectIds, status, personAssignmentFilter)
  const { allowTasks, allowComments, commentOnly, phraseScope } = resultKinds(parsed)
  const phrases = parsed.filters.phrase ?? []
  const rankedIds: number[] = []
  const descriptionById = new Map<number, string>()
  const commentById = new Map<number, { id: string | number; commentText: string; creatorName: string; createdAt?: Date | string }>()
  const commenters = parsed.filters.commenter?.filter(({ negated }) => !negated) ?? []
  const commentMode = allowComments && (commenters.length > 0 || (commentOnly && !parsed.text))
  if (commentMode) {
    const matching = commenterWhere(commenters, parsed.text, phrases)
    const effectiveWhere: Prisma.TaskWhereInput = { ...where, AND: [...((where.AND ?? []) as Prisma.TaskWhereInput[]), { comments: { some: matching } }] }
    const taskWhere: Prisma.TaskWhereInput = { AND: [effectiveWhere, extraWhere] }
    const commentTaskWhere: Prisma.TaskWhereInput = { AND: [stripPositiveCommentWhere(where), extraWhere] }
    let cursorValid = true
    let page: { taskId: number }[]
    if (taskOrderBy) {
      page = (await prisma.task.findMany({
        where: taskWhere, select: { id: true }, orderBy: taskOrderBy, take: limit,
        skip: cursorId ? 1 : 0, ...(cursorId ? { cursor: { id: cursorId } } : {}),
      })).map(({ id }) => ({ taskId: id }))
    } else {
      const anchor = cursorId ? await prisma.comment.findFirst({
        where: { ...matching, taskId: cursorId, task: commentTaskWhere },
        select: { createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }) : null
      cursorValid = !cursorId || Boolean(anchor)
      const having = anchor && cursorId ? { OR: [
        { createdAt: { _max: { lt: anchor.createdAt } } },
        { createdAt: { _max: { equals: anchor.createdAt } }, taskId: { lt: cursorId } },
      ] } : undefined
      const groups = cursorValid ? await prisma.comment.groupBy({
        by: ['taskId'], where: { ...matching, task: commentTaskWhere },
        _max: { createdAt: true }, having,
        orderBy: [{ _max: { createdAt: 'desc' } }, { taskId: 'desc' }], take: limit,
      }) : []
      page = groups
    }
    const comments = page.length > 0 && typeof prisma.$queryRaw === 'function'
      ? await (async () => {
          const conditions: Prisma.Sql[] = [
            Prisma.sql`c."taskId" = p.task_id`,
            Prisma.sql`c."activity" IS NULL`,
          ]
          if (commenters.length > 0) {
            const branches = commenters.map(({ value, userIds }) => {
              const name = value.replace(/^@/, '').trim()
              const id = /^\d+$/.test(name) && Number.isSafeInteger(Number(name)) && Number(name) > 0 ? Number(name) : null
              if (id !== null) return Prisma.sql`c."creatorId" = ${id}`
              if (userIds !== undefined) return userIds.length > 0 ? Prisma.sql`c."creatorId" = ANY(${userIds}::int[])` : Prisma.sql`FALSE`
              return Prisma.sql`(LOWER(u."displayName") = LOWER(${name}) OR LOWER(u.email) = LOWER(${name}))`
            })
            conditions.push(Prisma.sql`(${Prisma.join(branches, ' OR ')})`)
          }
          const words = parsed.text.trim() ? parsed.text.trim().split(/\s+/) : []
          for (const word of words) {
            const pat = `%${escapeLikePattern(word)}%`
            conditions.push(Prisma.sql`(c."commentText" ILIKE ${pat} ESCAPE '\\' OR c.text ILIKE ${pat} ESCAPE '\\')`)
          }
          for (const { value, negated } of phrases) {
            const pat = `%${escapeLikePattern(value)}%`
            conditions.push(negated
              ? Prisma.sql`NOT (COALESCE(c."commentText", '') ILIKE ${pat} ESCAPE '\\' OR COALESCE(c.text, '') ILIKE ${pat} ESCAPE '\\')`
              : Prisma.sql`(c."commentText" ILIKE ${pat} ESCAPE '\\' OR c.text ILIKE ${pat} ESCAPE '\\')`)
          }
          const pageTaskIds = page.map(({ taskId }) => taskId)
          const rawRows = await prisma.$queryRaw<{
            id: number
            taskId: number
            commentText: string | null
            text: string | null
            createdAt: Date
            creatorDisplayName: string | null
            creatorEmail: string | null
          }[]>(Prisma.sql`
            SELECT latest.id, latest."taskId", latest."commentText", latest.text, latest."createdAt", latest."creatorDisplayName", latest."creatorEmail"
            FROM UNNEST(${pageTaskIds}::int[]) WITH ORDINALITY AS p(task_id, ord)
            CROSS JOIN LATERAL (
              SELECT c.id, c."taskId", c."commentText", c.text, c."createdAt", u."displayName" AS "creatorDisplayName", u.email AS "creatorEmail"
              FROM "Comment" c
              LEFT JOIN "User" u ON u.id = c."creatorId"
              WHERE ${Prisma.join(conditions, ' AND ')}
              ORDER BY c."createdAt" DESC, c.id DESC
              LIMIT 1
            ) latest
            ORDER BY p.ord ASC
          `)
          return rawRows.map((row) => ({
            id: row.id,
            taskId: row.taskId,
            commentText: row.commentText ?? '',
            text: row.text ?? '',
            createdAt: row.createdAt,
            creator: row.creatorDisplayName != null || row.creatorEmail != null
              ? { displayName: row.creatorDisplayName, email: row.creatorEmail ?? '' }
              : null,
          }))
        })()
      : await Promise.all(page.map(({ taskId }) => prisma.comment.findFirst({
          where: { ...matching, taskId, task: commentTaskWhere },
          select: { id: true, taskId: true, commentText: true, text: true, createdAt: true, creator: { select: { displayName: true, email: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })))
    for (const comment of comments) {
      if (!comment) continue
      rankedIds.push(comment.taskId)
      const { text, ...rest } = comment
      commentById.set(comment.taskId, { ...rest, commentText: searchPreviewText(comment.commentText || text || ''), creatorName: comment.creator?.displayName || comment.creator?.email || '' })
    }
    return { where: effectiveWhere, rankedIds, descriptionById, commentById, partial: false, paged: true, cursorValid, commentMode }
  }
  if (!parsed.text) return { where, rankedIds, descriptionById, commentById, partial: false, commentMode }

  const maxWindow = 800
  const maxCandidates = 1600
  const maxIterations = 4
  const seen = new Set<number>()
  let window = 100
  let iterations = 0
  let exhausted = false
  while (iterations < maxIterations && seen.size < maxCandidates && (scanAll || (cursorId != null
    ? rankedIds.indexOf(cursorId) < 0 || rankedIds.length - rankedIds.indexOf(cursorId) - 1 < limit
    : rankedIds.length < limit))) {
    iterations++
    const [tasks, comments] = await Promise.all([
      !allowTasks ? Promise.resolve([]) : searchTasks({ searchQuery: parsed.text, projectIds, status: parsed.filters.is ? undefined : status, topK: window, keywordOnly: true }),
      !allowComments ? Promise.resolve([]) : searchComments({ searchQuery: parsed.text, projectIds, status: parsed.filters.is ? undefined : status, topK: window, limit: window, keywordOnly: true, groupByTask: false }),
    ])
    const candidates = [...tasks.map((row) => ({ id: Number(row.id), description: row.descriptionText, comment: undefined })),
      ...comments.map((row) => ({ id: Number(row.taskId), description: '', comment: row }))]
    let truncated = false
    const fresh = candidates.filter(({ id, description, comment }) => {
      if (!Number.isInteger(id) || seen.has(id)) return false
      if (comment && phraseScope === 'comment' && !commentHasPhrases(comment.commentText ?? '', phrases)) return false
      if (seen.size >= maxCandidates) {
        truncated = true
        return false
      }
      seen.add(id)
      if (description) descriptionById.set(id, description)
      if (comment) commentById.set(id, { id: comment.id, commentText: comment.commentText, creatorName: comment.creatorName, createdAt: comment.createdAt ? new Date(comment.createdAt) : undefined })
      return true
    })
    if (fresh.length) {
      const matches = await prisma.task.findMany({
        where: { AND: [where, extraWhere], id: { in: fresh.map(({ id }) => id) } },
        select: { id: true },
      })
      const matching = new Set(matches.map((row) => row.id))
      rankedIds.push(...fresh.map(({ id }) => id).filter((id) => matching.has(id)))
    }
    if (tasks.length < window && comments.length < window && !truncated) {
      exhausted = true
      break
    }
    window = Math.min(window * 2, maxWindow)
  }
  return { where, rankedIds, descriptionById, commentById, partial: !exhausted, commentMode }
}
