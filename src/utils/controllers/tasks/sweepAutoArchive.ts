import type { UserId, ProjectId, TaskId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import createArchiveActivity from "@/utils/controllers/activities/createArchiveActivity";
import sendNotificationForTask from "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove";
import { cancelDueDateJob } from "@/utils/controllers/tasks/duedateQueue";
import {
  broadcastBoardChange,
  broadcastTaskChange,
} from "@/lib/realtime/server";
import { generalConfig } from "@/lib/configs/general.config";
import type { IUser } from "@/models/model";

export const AUTO_ARCHIVE_BATCH = 50;
const AUTO_ARCHIVE_CONCURRENCY = 5;

type CandidateRow = {
  id: number;
  projectId: number;
  cutoff?: Date | string;
  autoArchiveAfterDays?: number;
};

async function archiveCandidate(task: CandidateRow, actor: IUser, now: Date): Promise<boolean> {
  try {
    const cutoff = task.cutoff !== undefined
      ? new Date(task.cutoff)
      : new Date(now.getTime() - (task.autoArchiveAfterDays ?? 0) * 24 * 60 * 60 * 1000);
    const { count } = await prisma.task.updateMany({
      where: {
        id: task.id,
        status: "Normal",
        parentTaskId: null,
        createdAt: { lte: cutoff },
        AND: [
          { OR: [{ updatedAt: null }, { updatedAt: { lte: cutoff } }] },
          { OR: [{ lastCommentAt: null }, { lastCommentAt: { lte: cutoff } }] },
          { OR: [{ dueDate: null }, { dueDate: { lte: now } }] },
        ],
      },
      data: {
        status: "Archive",
        archivedAt: now,
        deletedAt: null,
        updatedAt: now,
      },
    });
    if (count === 0) return false;

    await Promise.all([
      cancelDueDateJob(task.id, task.projectId),
      createArchiveActivity({
        taskId: task.id,
        fromUserId: actor.id,
        fromUserDisplayName: actor.displayName ?? "HyperAI",
        fromUser: actor,
        newStatus: "Archive",
      }),
    ]);
    sendNotificationForTask(actor.id, "TaskArchived", task.id, task.projectId, null);
    void broadcastTaskChange(task.id as TaskId, { originUserId: actor.id as UserId });
    return true;
  } catch (error) {
    console.log("🚀 ~ sweepAutoArchives ~ row error:", error);
    return false;
  }
}

export async function sweepAutoArchives(): Promise<number> {
  const candidates = await prisma.$queryRaw<CandidateRow[]>`
    SELECT t.id, t."projectId",
      p."autoArchiveAfterDays",
      now() - p."autoArchiveAfterDays" * interval '1 day' AS cutoff
    FROM "Task" t
    JOIN "Project" p ON p.id = t."projectId"
    WHERE t.status = 'Normal'
      AND t."parentTaskId" IS NULL
      AND p."autoArchiveAfterDays" IS NOT NULL
      AND p."autoArchiveAfterDays" > 0
      AND (t."dueDate" IS NULL OR t."dueDate" <= now())
      AND GREATEST(
            t."createdAt",
            COALESCE(t."updatedAt", t."createdAt"),
            COALESCE(t."lastCommentAt", t."createdAt")
          ) <= now() - p."autoArchiveAfterDays" * interval '1 day'
    ORDER BY t."updatedAt" ASC NULLS FIRST
    LIMIT ${AUTO_ARCHIVE_BATCH}
  `;

  if (candidates.length === 0) return 0;

  const hyperAi = await prisma.user.findUnique({
    where: { id: generalConfig.hyperAiId },
    select: { id: true, displayName: true, email: true, photoURL: true },
  });
  const actor = (hyperAi ?? {
    id: generalConfig.hyperAiId,
    displayName: "HyperAI",
  }) as IUser;

  let archived = 0;
  const touchedProjects = new Set<number>();
  const now = new Date();

  for (let start = 0; start < candidates.length; start += AUTO_ARCHIVE_CONCURRENCY) {
    const chunk = candidates.slice(start, start + AUTO_ARCHIVE_CONCURRENCY);
    const results = await Promise.all(chunk.map((task) => archiveCandidate(task, actor, now)));
    chunk.forEach((task, index) => {
      if (!results[index]) return;
      touchedProjects.add(task.projectId);
      archived += 1;
    });
  }

  for (const projectId of touchedProjects) {
    void broadcastBoardChange(projectId as ProjectId, { originUserId: actor.id as UserId });
  }

  return archived;
}
