import { Prisma } from '@prisma/client'
import { ISection } from '@/models/model'
import prisma from '@/lib/prisma'
import sortByStringParam from '@/utils/sortByParam'
import { buildViewColumnEntry } from './viewColumnEntry'
import { applyColumnVisibility } from './viewColumnVisibility'

export const boardColumnsForProject = async (
  projectId: number,
  tx: Prisma.TransactionClient = prisma
): Promise<ISection[]> => {
  const sections = await tx.section.findMany({
    where: { projectId, deleted: false },
    orderBy: [{ ranking: 'asc' }, { id: 'asc' }],
  })
  return sections.map((section) => buildViewColumnEntry(section) as unknown as ISection)
}

async function updateBoardViewColumns(
  projectId: number,
  mapColumns: (columns: ISection[]) => unknown[],
  where: Prisma.ViewWhereInput = {}
) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT v."id"
      FROM "View" v
      JOIN "Project_View" pv ON pv."id" = v."project_view_id"
      WHERE pv."projectId" = ${projectId}
      FOR UPDATE OF v
    `
    const views = await tx.view.findMany({
      where: { ...where, project_view: { projectId } },
      select: { id: true, board_columns_view: true }
    })
    const needsFallback = views.some((view) => !Array.isArray(view.board_columns_view) || view.board_columns_view.length === 0)
    const fallbackColumns = needsFallback ? await boardColumnsForProject(projectId, tx) : []
    const updates = views.map((view) => {
      const stored = Array.isArray(view.board_columns_view) && view.board_columns_view.length > 0
        ? (view.board_columns_view as unknown as ISection[])
        : fallbackColumns
      return { id: view.id, columns: mapColumns(stored) }
    })
    if (updates.length > 1 && typeof tx.$executeRaw === "function") {
      const ids = updates.map((entry) => entry.id)
      const columnsJson = updates.map((entry) => JSON.stringify(entry.columns))
      await tx.$executeRaw`
        UPDATE "View" AS v
        SET "board_columns_view" = u."board_columns_view"
        FROM unnest(${ids}::text[], ${columnsJson}::jsonb[]) AS u("id", "board_columns_view")
        WHERE v."id" = u."id"
      `
      return
    }
    await Promise.all(updates.map(async (entry) => {
      await tx.view.update({
        where: { id: entry.id },
        data: { board_columns_view: entry.columns as unknown as Prisma.InputJsonValue },
        select: { id: true }
      })
    }))
  }, { timeout: 20000, maxWait: 10000 })
}

export async function appendSectionToAllViews(
  projectId: number,
  section: { id: number; section_title: string; ranking: string; [key: string]: unknown },
  _currentUserId?: number
) {
  await updateBoardViewColumns(projectId, (columns) => [
    ...columns.filter((column) => (column.id ?? column.sectionId) !== section.id),
    buildViewColumnEntry(section)
  ])
}

export async function updateSectionInAllViews(
  projectId: number,
  sectionId: number,
  updates: { section_title?: string; ranking?: string; isDone?: boolean | null }
) {
  await updateBoardViewColumns(projectId, (columns) => {
    const updated = columns.map((col) =>
      col.id === sectionId ? { ...col, ...updates } : col
    )
    return updates.ranking !== undefined && updates.ranking !== null
      ? sortByStringParam([...updated], 'ranking')
      : updated
  })
}

export async function removeSectionFromAllViews(sectionId: number, projectId: number) {
  await updateBoardViewColumns(projectId, (columns) =>
    columns.filter((col) => col.id !== sectionId)
  )
}

export async function setSectionVisibilityInAllViews(
  section: { id: number; projectId: number; section_title: string; ranking: string },
  visible: boolean,
  actingUserId: number
) {
  await updateBoardViewColumns(
    section.projectId,
    (columns) => applyColumnVisibility(columns, section, visible),
    {
      OR: [
        { unsaved_User_Project_View: { none: {} } },
        { unsaved_User_Project_View: { some: { userId: actingUserId } } }
      ]
    }
  )
}
