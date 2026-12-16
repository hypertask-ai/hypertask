import type { Prisma, PrismaClient } from '@prisma/client'

export type TaskRelationRow = {
  sourceTaskId: number
  targetTaskId: number
  relationType: string
}

type BlockingEdge = {
  blockerId: number
  blockedId: number
}

export const isBlockingRelationType = (relationType: string): boolean =>
  relationType === 'BlockedBy' || relationType === 'BlockedTo'

export const blockingEdge = (row: TaskRelationRow): BlockingEdge | null => {
  if (row.relationType === 'BlockedBy') {
    return { blockerId: row.targetTaskId, blockedId: row.sourceTaskId }
  }
  if (row.relationType === 'BlockedTo') {
    return { blockerId: row.sourceTaskId, blockedId: row.targetTaskId }
  }
  return null
}

export const sameBlockingEdge = (row: TaskRelationRow, other: TaskRelationRow): boolean => {
  const edge = blockingEdge(row)
  const otherEdge = blockingEdge(other)
  return (
    edge !== null &&
    otherEdge !== null &&
    edge.blockerId === otherEdge.blockerId &&
    edge.blockedId === otherEdge.blockedId
  )
}

const pairKey = (row: TaskRelationRow) => `${row.sourceTaskId}:${row.targetTaskId}`

export async function wouldCreateBlockingCycle(
  db: PrismaClient | Prisma.TransactionClient,
  candidate: TaskRelationRow,
  pendingRelations: readonly TaskRelationRow[] = [],
): Promise<boolean> {
  const candidateEdge = blockingEdge(candidate)
  if (!candidateEdge) return false
  if (candidateEdge.blockerId === candidateEdge.blockedId) return true
  const candidatePair = pairKey(candidate)
  const pendingPairs = new Set(pendingRelations.map(pairKey))
  const pendingEdges = pendingRelations
    .filter((row) => pairKey(row) !== candidatePair)
    .map(blockingEdge)
    .filter((edge): edge is BlockingEdge => edge !== null && edge.blockedId !== edge.blockerId)
  const visited = new Set<number>([candidateEdge.blockedId])
  let frontier = [candidateEdge.blockedId]
  while (frontier.length > 0) {
    const rows = await db.taskRelations.findMany({
      where: {
        OR: [
          { sourceTaskId: { in: frontier }, relationType: 'BlockedTo' },
          { targetTaskId: { in: frontier }, relationType: 'BlockedBy' },
        ],
      },
      select: { sourceTaskId: true, targetTaskId: true, relationType: true },
    })
    const edges = [
      ...rows
        .filter((row) => pairKey(row) !== candidatePair && !pendingPairs.has(pairKey(row)))
        .map(blockingEdge),
      ...pendingEdges.filter((edge) => frontier.includes(edge.blockerId)),
    ].filter((edge): edge is BlockingEdge => edge !== null)
    const next: number[] = []
    for (const edge of edges) {
      if (edge.blockedId === candidateEdge.blockerId) return true
      if (visited.has(edge.blockedId)) continue
      visited.add(edge.blockedId)
      next.push(edge.blockedId)
    }
    frontier = next
  }
  return false
}
