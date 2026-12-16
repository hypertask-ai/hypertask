import type { Prisma } from "@prisma/client";
import { FEATURE_FLAG_OWNER_USER_ID, isFeatureEnabled } from "@/lib/flags";
import { HTPR_10382_CYCLE_DELETE_GUARD_FLAG } from "@/lib/flags/definitions/htpr-10382-cycle-delete-guard";

export class ParentTaskNotFoundError extends Error {}

export class ParentTaskCycleError extends Error {
  constructor() {
    super("Parent task cannot be this task or one of its subtasks");
  }
}

export async function assertParentTaskOnBoard(
  tx: Prisma.TransactionClient,
  parentTaskId: number,
  projectId: number,
  childTaskId?: number,
): Promise<void> {
  const parents = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "Task"
    WHERE id = ${parentTaskId} AND "projectId" = ${projectId}
      AND status <> 'Deleted'
    FOR SHARE
  `;
  if (parents.length === 0) throw new ParentTaskNotFoundError();
  if (childTaskId == null) return;
  const cycleDeleteGuard = await isFeatureEnabled(HTPR_10382_CYCLE_DELETE_GUARD_FLAG, FEATURE_FLAG_OWNER_USER_ID);
  if (cycleDeleteGuard) {
    if (parentTaskId === childTaskId) throw new ParentTaskCycleError();
    const cycle = await tx.$queryRaw<{ id: number }[]>`
      WITH RECURSIVE ancestors AS (
        SELECT id, "parentTaskId"
        FROM "Task"
        WHERE id = ${parentTaskId}
        UNION
        SELECT t.id, t."parentTaskId"
        FROM "Task" t
        JOIN ancestors a ON t.id = a."parentTaskId"
      )
      SELECT id FROM ancestors
      WHERE id = ${childTaskId}
      LIMIT 1
    `;
    if (cycle.length > 0) throw new ParentTaskCycleError();
  }
}
