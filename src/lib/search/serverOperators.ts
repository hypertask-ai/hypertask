import { Prisma } from '@prisma/client'
import prisma from '@/lib/prisma'
import { MAX_SEARCH_OPERATOR_CLAUSES, operatorMatches, parseSearchQuery, type NameOperator, type Names, type ParsedSearch } from './operators'

async function lookupNames(operator: NameOperator, prefix: string, projectIds: number[], personProjectIds: number[]): Promise<string[]> {
  const scope = operator === 'commenter' ? personProjectIds : projectIds
  if (!scope.length) return []
  if (operator === 'in' || operator === 'board') {
    const rows = await prisma.project.findMany({
      where: { id: { in: scope }, title: { startsWith: prefix, mode: 'insensitive' } },
      select: { title: true },
    })
    return rows.map((row) => row.title ?? '')
  }
  if (operator === 'label') {
    const rows = await prisma.label.findMany({
      where: { projectId: { in: scope }, value: { startsWith: prefix, mode: 'insensitive' } },
      select: { value: true },
    })
    return rows.map((row) => row.value ?? '')
  }
  const rows = await prisma.user.findMany({
    where: { displayName: { startsWith: prefix, mode: 'insensitive' }, OR: personScopeWhere(scope, operator === 'commenter') },
    select: { displayName: true },
  })
  return rows.map((row) => row.displayName ?? '')
}

function personScopeWhere(projectIds: number[], includeCommenters: boolean): Prisma.UserWhereInput[] {
  return [
    { tasks: { some: { projectId: { in: projectIds } } } },
    { assignees: { some: { task: { projectId: { in: projectIds } } } } },
    { members: { some: { projectId: { in: projectIds } } } },
    ...(includeCommenters ? [{ comments: { some: { activity: { equals: Prisma.DbNull }, task: { projectId: { in: projectIds }, status: { in: ['Normal' as const, 'Archive' as const] } } } } }] : []),
  ]
}

export async function parseSearchWithNames(raw: string, projectIds: number[], personProjectIds = projectIds, logicEnabled = false): Promise<ParsedSearch> {
  const names: Names = {}
  const lookedUp = new Set<string>()
  const lookups: { operator: NameOperator; prefix: string }[] = []
  for (const { operator, valueStart } of operatorMatches(raw).slice(0, MAX_SEARCH_OPERATOR_CLAUSES)) {
    if (!['from', 'assignee', 'in', 'board', 'label', 'commenter'].includes(operator)) continue
    const token = raw.slice(valueStart).match(/^@?[^\s"]+/)?.[0] ?? ''
    const prefix = token.replace(/^@/, '')
    const key = `${operator}:${prefix.toLowerCase()}`
    if (!prefix || /^\d+$/.test(prefix) || lookedUp.has(key)) continue
    lookedUp.add(key)
    lookups.push({ operator: operator as NameOperator, prefix })
  }
  const results = await Promise.all(lookups.map(({ operator, prefix }) => lookupNames(operator, prefix, projectIds, personProjectIds)))
  lookups.forEach(({ operator }, index) => {
    names[operator] = [...(names[operator] ?? []), ...results[index]]
  })
  const parsed = parseSearchQuery(raw, names, true, logicEnabled)
  const groups = [
    { clauses: [...(parsed.filters.from ?? []), ...(parsed.filters.assignee ?? [])], isCommenter: false },
    { clauses: parsed.filters.commenter ?? [], isCommenter: true },
  ]
  await Promise.all(groups.map(async ({ clauses, isCommenter }) => {
    const filters = clauses.filter(({ value }) => !/^\d+$/.test(value.replace(/^@/, '').trim()))
    if (!filters.length) return
    const people = personProjectIds.length ? await prisma.user.findMany({
      where: { OR: personScopeWhere(personProjectIds, isCommenter) },
      select: { id: true, displayName: true, email: true },
    }) : []
    const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    for (const filter of filters) {
      const value = normalize(filter.value.replace(/^@/, '').trim())
      filter.userIds = value ? people.filter((person) =>
        normalize(person.displayName ?? '').includes(value) || normalize(person.email).includes(value)
      ).map((person) => person.id) : []
    }
  }))
  return parsed
}

export async function parseSearchWithChipNames(raw: string, projectIds: number[], personProjectIds = projectIds, logicEnabled = false) {
  const normalized = raw.replace(/(^|\s)(-?(?:in|board):)#(?=\S)/gi, '$1$2')
  const parsed = await parseSearchWithNames(normalized, projectIds, personProjectIds, logicEnabled)
  for (const key of ['in', 'board'] as const) {
    for (const filter of parsed.filters[key] ?? []) filter.value = filter.value.replace(/^#/, '')
  }
  return parsed
}
