import type { ProjectId, UserId } from "@/lib/ids";
import { NextResponse } from "next/server";
import { z } from "zod";
import { taskWriteRoute } from "./route";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";
import prisma from "@/lib/prisma";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { moveTaskToDifferentBoard } from "@/utils/controllers/tasks/moveToDifferentBoard";
import { isPlanLimitReachedError } from "@/lib/planLimits";
import { toErrorMessage } from "@/lib/api/errorMessage";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { BULK_MOVE_BOARD_LIMIT } from "@/lib/kanbanBulkSelection";

const positiveId = z.number().int().positive();

async function loadParentChains(sourceProjectId: number, selected: number[]) {
  const parents = new Map<number, number | null>();
  const queried = new Set<number>();
  let frontier = selected;
  while (frontier.length > 0) {
    for (const id of frontier) queried.add(id);
    const rows = await prisma.task.findMany({
      where: { projectId: sourceProjectId, id: { in: frontier } },
      select: { id: true, parentTaskId: true },
    });
    const next = new Set<number>();
    for (const { id, parentTaskId } of rows) {
      parents.set(id, parentTaskId);
      if (parentTaskId != null && !queried.has(parentTaskId)) next.add(parentTaskId);
    }
    frontier = [...next];
  }
  return parents;
}

export const POST = taskWriteRoute({
  schema: z.object({ ids: z.array(positiveId).min(1).max(BULK_MOVE_BOARD_LIMIT), sourceProjectId: positiveId, projectId: positiveId, sectionId: positiveId, agentId: z.string().optional() }),
  validationMessage: "Invalid move request",
  prepare: async (session) => ({ session, currentUser: await loadSessionUserRecord(session.userId as UserId) }),
  operation: async ({ ids, sourceProjectId, projectId, sectionId }, { session, currentUser }) => {
    if (sourceProjectId === projectId) {
      return NextResponse.json({ message: "Choose another board" }, { status: 400 });
    }
    const selected = [...new Set(ids)];
    const [sourceRead, sectionRead, parentsRead] = await Promise.allSettled([
      prisma.project.findFirst({
        where: { id: sourceProjectId, ...taskWriteAccessWhere(session.userId, session.agentId, session.teamScope) },
        select: { id: true },
      }),
      prisma.section.findFirst({
        where: { id: sectionId, projectId, deleted: false, visibility: true, project: taskWriteAccessWhere(session.userId, session.agentId, session.teamScope) },
        select: { id: true },
      }),
      loadParentChains(sourceProjectId, selected),
    ]);
    if (sourceRead.status === "rejected") throw sourceRead.reason;
    if (sectionRead.status === "rejected") throw sectionRead.reason;
    if (!sourceRead.value) return NextResponse.json({ message: "Source board unavailable. Check your access." }, { status: 404 });
    if (!sectionRead.value) return NextResponse.json({ message: "Destination column unavailable. Check your access and choose a visible column." }, { status: 404 });
    if (parentsRead.status === "rejected") throw parentsRead.reason;
    const parents = parentsRead.value;
    const selectedSet = new Set(selected);
    const roots = selected.filter((id) => {
      if (!parents.has(id)) return false;
      const visited = new Set([id]);
      let parent = parents.get(id);
      while (parent != null && !visited.has(parent)) {
        if (selectedSet.has(parent)) return false;
        visited.add(parent);
        parent = parents.get(parent);
      }
      return true;
    });
    const errors = new Map<number, string>();
    for (const taskId of roots) {
      try {
        const current = await prisma.task.findFirst({
          where: { id: taskId, projectId: sourceProjectId, project: taskWriteAccessWhere(session.userId, session.agentId, session.teamScope) },
          select: { id: true },
        });
        if (!current) {
          errors.set(taskId, "Ticket is no longer accessible on the source board.");
          continue;
        }
        const result = await moveTaskToDifferentBoard({ taskId, targetProjectId: projectId, targetSectionId: sectionId, currentProjectId: sourceProjectId, currentUser, agentId: session.agentId, teamScope: session.teamScope });
        if (!result.success) errors.set(taskId, result.error || "Move was refused. Check permissions and try again.");
      } catch (error) {
        console.error("Bulk board move failed", taskId, error);
        const reason = isPlanLimitReachedError(error) ? toErrorMessage(error, "Plan limit reached.") : "The move could not finish.";
        errors.set(taskId, `${reason} The family may be partially moved or cleanup may be incomplete. Check both boards before retrying.`);
      }
    }
    const selectedOnSource = selected.filter((id) => parents.has(id));
    const moved = selectedOnSource.length === 0 ? [] : await prisma.task.findMany({
      where: { id: { in: selectedOnSource }, projectId, project: taskWriteAccessWhere(session.userId, session.agentId, session.teamScope) },
      select: { id: true },
    });
    const movedIds = moved.map((task) => task.id);
    const movedSet = new Set(movedIds);
    const issues = selected.flatMap((id) => {
      if (!parents.has(id)) return [{ id, message: "Ticket is no longer accessible on the source board." }];
      const visited = new Set<number>();
      let ancestor: number | null | undefined = id;
      while (ancestor != null && !visited.has(ancestor)) {
        visited.add(ancestor);
        const message = errors.get(ancestor);
        if (message) return [{ id, message }];
        ancestor = parents.get(ancestor);
      }
      return movedSet.has(id) ? [] : [{ id, message: "Move was not confirmed. Check both boards before retrying." }];
    });
    for (const id of [sourceProjectId, projectId]) void broadcastBoardChange(id as ProjectId, { originUserId: session.userId as UserId });
    return NextResponse.json({ movedIds, failedIds: selected.filter((id) => !movedSet.has(id)), issues });
  },
});
