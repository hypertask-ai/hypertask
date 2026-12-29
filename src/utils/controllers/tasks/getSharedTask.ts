import { stripForeignTaskRelations } from "@/lib/tasks/sameBoardRelations";
import { visibleWaitingOnActivity } from "@/lib/tasks/waitingOnActivitySql";
import { scrubStoredTaskSummary } from "@/lib/tasks/redactWaitingActivities";
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import {
  PRIVATE_AGENT_DISPLAY_NAME,
  redactAgentIdentitiesForPublicShare,
} from "@/lib/agents/publicAgent";
import {
  publicSharedTaskSelect,
  toPublicSharedComment,
  toPublicSharedTask,
  type SharedCommentRow,
} from "@/lib/tasks/publicSharedTask";
import type { UserId } from "@/lib/ids";
import { IComment } from "@/models/model";

type SharedCommentWithAgentAttribution = Record<string, unknown> & {
  agentId: unknown;
  agent: unknown;
  agentDisplayName: unknown;
};

type RedactedSharedComment<T extends SharedCommentWithAgentAttribution> = Omit<
  T,
  "agentId" | "agent" | "agentDisplayName"
> & {
  agentId: null;
  agent: null;
  agentDisplayName: string | null;
};

export const redactSharedComments = <
  T extends SharedCommentWithAgentAttribution,
>(
  comments: T[]
): RedactedSharedComment<T>[] =>
  comments.map((comment) => {
    const agentAuthored = Boolean(
      comment.agentId || comment.agent || comment.agentDisplayName
    );
    const redacted = redactAgentIdentitiesForPublicShare(comment);

    return {
      ...redacted,
      agentId: null,
      agent: null,
      agentDisplayName: agentAuthored ? PRIVATE_AGENT_DISPLAY_NAME : null,
    };
  });

export const getSharedComments = async (
  taskId: string | string[] | undefined
) => {
  try {
    const sharedActivity = visibleWaitingOnActivity(
      0 as UserId,
      Prisma.sql`(SELECT "projectId" FROM "Task" share_task WHERE share_task.id = c."taskId")`,
      Prisma.sql`c.activity`,
    );
    const comments = await prisma.$queryRaw<SharedCommentRow[]>`
          SELECT
              c.id,
              c.text,
              c."taskId",
              c."createdAt",
              ${sharedActivity} AS activity,
              c."agentId",
              c."agentDisplayName",
  
          -- =========== reactions
          (
      SELECT JSONB_AGG(reaction_data)
      FROM (
          SELECT JSONB_BUILD_OBJECT(
              'emoji', r."emoji",
              'count', COUNT(r.id),
              'unified', r."unified",
              -- HTPR-7122: an agent reaction shows an agent, never its owner. A public
              -- share names no agent, like its comments.
              'users', JSONB_AGG(CASE WHEN r."agentId" IS NULL THEN JSONB_BUILD_OBJECT(
                  'id', NULL,
                  'displayName', u."displayName",
                  'photoURL', u."photoURL"
              ) ELSE JSONB_BUILD_OBJECT(
                  'id', NULL,
                  'isAgent', true,
                  'displayName', 'Private agent',
                  'photoURL', NULL
              ) END)
          ) AS reaction_data
          FROM "Reaction" r
          JOIN "User" u ON r."userId" = u.id
          WHERE r."commentId" = c.id AND r."isDeleted" = false
          GROUP BY
              r."emoji",
              r."unified"
          ) reactions_subquery
          ) AS reactions,
  
          -- =========== attachments
          (
                  SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
                      'id', a.id,
                      'createdAt', a."createdAt",
                      'fileType', a."fileType",
                      'fileSource', a."fileSource",
                      'fileName', a."fileName",
                      'fileSize', a."fileSize"
                  ))
                  FROM "Attachment" a
                  WHERE a."commentId" = c.id
              ) as attachments,
  
          -- =========== creator
          CASE WHEN creator.id IS NULL THEN 'null'::jsonb ELSE JSONB_BUILD_OBJECT(
              'displayName', creator."displayName",
              'photoURL', creator."photoURL"
          ) END AS creator,
          CASE WHEN agent.id IS NULL THEN 'null'::jsonb ELSE JSONB_BUILD_OBJECT(
              'id', agent.id,
              'displayName', agent."displayName",
              'photoURL', agent."photoURL"
          ) END AS agent
  
          FROM "Comment" c
          LEFT JOIN "User" creator ON c."creatorId" = creator."id"
          LEFT JOIN "Agent" agent ON c."agentId" = agent."id"
          
          WHERE "taskId" = ${parseInt(taskId as string)}
          GROUP BY
              c.id,
              c.text,
              c."taskId",
              c."creatorId",
              c."createdAt",
              c.activity,
              c."agentId",
              c."agentDisplayName",
              creator."id",
              agent."id"
          ORDER BY c."createdAt" ASC;
      `;
    return {
      status: 200,
      json: redactSharedComments(comments).map(toPublicSharedComment),
    };
  } catch (error) {
    console.log(error);
    return {
      status: 500,
      json: { message: "Internal server error" },
    };
  }
};

export const getSharedTaskInfo = async (shareId: string) => {
  const shared = await prisma.taskSharing.findFirst({
    where: {
      id: shareId,
    },
    select: publicSharedTaskSelect,
    relationLoadStrategy: "join",
  });

  if (!shared) return null;
  shared.task = stripForeignTaskRelations(shared.task);
  const summaryRow = shared.task.Task_Summary[0];
  if (summaryRow?.content) summaryRow.content = await scrubStoredTaskSummary(summaryRow.content, shared.task.id, 0, shared.task.projectId) ?? summaryRow.content;
  return toPublicSharedTask(shared);
};

export const processSharedComments = (comments: IComment[]) => {
  const initialMap: any = {};
  comments.slice(0, -1).map((item: IComment, index: number) => {
    initialMap[index] = false;
  });

  return initialMap;
};

export const checkIfBoardMember = async (userId: number, projectId: number) => {
  try {
    const project = await prisma.project.findFirst({
      relationLoadStrategy: "join",
      where: {
        id: projectId,
        status: "Normal",
      },
      select: {
        id: true,
        ownerId: true,
        members: {
          where: { userId, agentId: null },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (!project) {
      return 400;
    }

    if (project.ownerId === userId || project.members.length > 0) {
      return 200;
    }

    return 201;
  } catch (error) {
    console.log("🚀 ~ error:", error);
    return 400;
  }
};

export const isShareLinkLive = (
  share: { expired: boolean; expiredAt: Date | null; task: { status: string } },
  now = new Date()
) =>
  !share.expired &&
  !(share.expiredAt && share.expiredAt <= now) &&
  share.task.status !== "Deleted";
