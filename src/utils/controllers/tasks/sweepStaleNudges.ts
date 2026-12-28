import type { UserId } from "@/lib/ids";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { broadcastInboxChange } from "@/lib/realtime/server";
import { generalConfig } from "@/lib/configs/general.config";
import { DONE_SECTION_NAMES } from "@/lib/doneColumns";
import {
  createTaskNotifications,
  getUserIdsForNotification,
} from "./invokeDueDate";

export const STALE_NUDGE_BATCH = 50;

type ClaimedStaleTask = {
  id: number;
  projectId: number;
  userId: number;
  staleNudgedAt: Date;
};

export async function sweepStaleNudges(): Promise<number> {
  const claimed = await prisma.$queryRaw<ClaimedStaleTask[]>`
    WITH candidates AS (
      SELECT
        t.id,
        t."projectId",
        t."userId"
      FROM "Task" t
      JOIN "Project" p ON p.id = t."projectId"
      LEFT JOIN "Section" s ON s.id = t."sectionId" AND s.deleted = false
      WHERE t.status = 'Normal'
        AND t."parentTaskId" IS NULL
        AND t."deletedAt" IS NULL
        AND t."archivedAt" IS NULL
        AND p.status = 'Normal'
        AND p."stalenessEnabled" = true
        AND p."staleNudgeEnabled" = true
        AND NOT COALESCE(
          s."isDone",
          LOWER(BTRIM(t.section)) IN (${Prisma.join(DONE_SECTION_NAMES)})
        )
        AND GREATEST(
              COALESCE(t."sectionChangedAt", t."createdAt"),
              COALESCE(t."lastCommentAt", t."createdAt")
            ) <= now() - COALESCE(p."staleWarnDays", 7) * interval '1 day'
        AND (
          t."staleNudgedAt" IS NULL
          OR t."staleNudgedAt" < GREATEST(
            COALESCE(t."sectionChangedAt", t."createdAt"),
            COALESCE(t."lastCommentAt", t."createdAt")
          )
        )
      ORDER BY GREATEST(
        COALESCE(t."sectionChangedAt", t."createdAt"),
        COALESCE(t."lastCommentAt", t."createdAt")
      ) ASC
      LIMIT ${STALE_NUDGE_BATCH}
      FOR UPDATE OF t SKIP LOCKED
    )
    UPDATE "Task" t
    SET "staleNudgedAt" = now()
    FROM candidates c
    WHERE t.id = c.id
    RETURNING
      t.id,
      t."projectId",
      t."userId",
      t."staleNudgedAt"
  `;

  for (const task of claimed) {
    try {
      const userIds = await getUserIdsForNotification(
        task.id,
        task.userId,
        true,
      );
      await createTaskNotifications({
        fromUserId: generalConfig.hyperAiId,
        projectId: task.projectId,
        taskId: task.id,
        type: "TaskReminder",
        userIds,
      });
      for (const userId of userIds) {
        void broadcastInboxChange(userId as UserId, {
          originUserId: generalConfig.hyperAiId as UserId,
        });
      }
    } catch (error) {
      console.log("🚀 ~ sweepStaleNudges ~ row error:", error);
      try {
        if (task.staleNudgedAt && typeof prisma.$executeRaw === "function") {
          await prisma.$executeRaw`
            UPDATE "Task"
            SET "staleNudgedAt" = NULL
            WHERE id = ${task.id}
              AND "staleNudgedAt" = ${task.staleNudgedAt}
          `;
        }
      } catch (rollbackError) {
        console.log("🚀 ~ sweepStaleNudges ~ rollback error:", rollbackError);
      }
    }
  }

  return claimed.length;
}
