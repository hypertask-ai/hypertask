import { DATABASE_INT_MAX } from '@/lib/ids'
import prisma from '@/lib/prisma'
import type { InboxSplitKey } from '@/lib/inboxSplitSettings'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { getProjectListingWhere } from '@/utils/controllers/projects/getAllIncludes'
import type { InboxStructuredDataCompact } from '@/utils/helperFunctions/inboxHelpers'

const PROJECT_SPLIT = /^project:(\d+)$/

function splitProjectId(split: InboxSplitKey): number | null {
  const id = PROJECT_SPLIT.exec(split)?.[1]
  return id === undefined ? null : Number(id)
}

export function normalizeInboxStructuredHasUnseen(
  structured: InboxStructuredDataCompact,
  rows: readonly { seen: boolean }[],
): InboxStructuredDataCompact {
  if (!Array.isArray(structured.tabs)) return structured
  return {
    ...structured,
    tabs: structured.tabs.map((tab, index) => ({
      ...tab,
      hasUnseen: (structured.data[index] ?? []).some((row) => rows[row]?.seen === false),
    })),
  }
}

export async function keepAllowedSplits(
  splits: readonly InboxSplitKey[],
  ctx: McpAuthContext,
): Promise<InboxSplitKey[]> {
  const ids = splits.flatMap((split) => {
    const id = splitProjectId(split)
    return id !== null && id <= DATABASE_INT_MAX ? [id] : []
  })
  const boards = ids.length === 0 ? [] : await prisma.project.findMany({
    where: { AND: [{ id: { in: ids } }, getProjectListingWhere(ctx.user.id, ctx.agentId, ctx.teamScope)] },
    select: { id: true },
  })
  const allowed = new Set(boards.map(({ id }) => id))
  return splits.filter((split) => {
    const id = splitProjectId(split)
    return id === null || allowed.has(id)
  })
}
