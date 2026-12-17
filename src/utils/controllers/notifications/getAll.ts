import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { agentScopeEnforced } from "@/lib/auth/agentScope";
import { notificationBoardAccessWhere } from "@/utils/controllers/notifications/boardAccess";
import { NotificationType, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { userCommentCountsByTaskId } from "@/utils/controllers/tasks/userCommentCounts";
import { getInboxTabs } from "@/utils/helperFunctions/helperFunctions";
import { markQuietAgentMentions } from "@/utils/controllers/notifications/quietOwnerInbox";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { generalConfig } from "@/lib/configs/general.config";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import {
  getShowImportantSplit,
  getSplitsNoImportant,
} from "@/lib/inboxSplitSettings";
import { visibleUserInboxWhere } from "@/utils/controllers/notifications/visibleInboxScope";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  buildRecentInboxActors,
  normalizeInboxActorActivityRows,
  type InboxActorActivityRow,
} from "@/utils/controllers/notifications/recentActors";
import {
  agentIdsRequiringImportantPermission,
  directReplyStateForNotification,
  directReplyTypesByTask,
} from "@/utils/controllers/notifications/agentImportantPermission";

export function inboxTaskSelect(userId: number, includeCachedDescription = false): Prisma.TaskSelect {
  return {
    _count: {
      select: {
        comments: {
          where: { creatorId: { not: null } },
        },
      },
    },
    id: true,
    projectId: true,
    uniqueIndex: true,
    sectionId: true,
    priority: true,
    title: true,
    ...(includeCachedDescription ? { description_: { select: { content: true } } } : {}),
    estimate: true,
    section: true,
    sectionChangedAt: true,
    updatedAt: true,
    assignees: { select: { userId: true, agentId: true } },
    createdAt: true,
    lastCommentAt: true,
    staleNudgedAt: true,
    waitingOnUserId: true,
    waitingOnAgentId: true,
    waitingOnSetById: true,
    waitingOnSetAt: true,
    comments: {
      where: { agentId: null, creatorId: { not: null } },
      orderBy: { createdAt: "desc" as const },
      take: 1,
      select: { createdAt: true },
    },
    taskLabels: { include: { label: true }, orderBy: { id: "asc" } },
    ticketNumber: true,
    dueDate: true,
    status: true,
    savedContent: {
      where: { userId, commentId: null },
      select: { id: true },
    },
  };
}

export function notificationInboxInclude(
  userId: number,
  includeCachedDescription = false
): Prisma.NotificationInclude {
  return {
    comment: { select: { id: true, text: true, kind: true } },
    reaction: { select: { emoji: true } },
    notification_invite: { select: { inviteURL: true } },
    project: {
      select: { id: true, title: true, name: true, teamId: true, stalenessEnabled: true, section: { where: { deleted: false }, select: { section_title: true, isDone: true } } },
    },
    task: {
      select: inboxTaskSelect(userId, includeCachedDescription),
    },
    fromUser: { select: { displayName: true, photoURL: true } },
    fromAgent: { select: { displayName: true, photoURL: true } },
  };
}

const visibleInboxSql = (userId: number) => {
  const selfTriggeredHiddenTypes = Prisma.join(
    inboxConfig.selfTriggeredHidden.map((type) => Prisma.sql`${type}`),
  );

  return Prisma.sql`
    n."status" = 'Normal'::"Status"
    AND n."archivedAt" IS NULL
    AND n."userId" = ${userId}
    AND n."agentId" IS NULL
    AND (
      n."fromUserId" IS NULL
      OR n."fromUserId" <> ${userId}
      OR n."fromAgentId" IS NOT NULL
      OR n."type"::text NOT IN (${selfTriggeredHiddenTypes})
    )
    AND (
      t."status" = 'Normal'::"Status"
      OR (
        t."status" = 'Archive'::"Status"
        AND n."returnedFromReminders" = true
      )
    )
    -- Mirror projectContentAccessWhere(userId): a removed member's old
    -- notifications must not keep returning the task (HTPR-7182).
    AND EXISTS (
      SELECT 1
      FROM "Project" AS p
      WHERE p.id = t."projectId"
        AND p."status" = 'Normal'::"Status"
        AND (
          p."ownerId" = ${userId}
          OR EXISTS (
            SELECT 1
            FROM "Member" AS m
            WHERE m."projectId" = p.id
              AND m."userId" = ${userId}
              AND m."agentId" IS NULL
          )
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "Reminder" AS r
      WHERE r."taskId" = t.id
        AND r."status" = 'Normal'::"Status"
    )
  `;
};

export async function getInboxNotifications(
  userId: number,
  client: typeof prisma = prisma,
  { withCachedDescription = true }: { withCachedDescription?: boolean } = {},
  agentId?: string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  if ((teamScope != null || (agentId && agentScopeEnforced()))) {
    const where = { AND: [visibleUserInboxWhere(userId), notificationBoardAccessWhere(userId, agentId, teamScope)] };
    const selectedRows = await client.notification.findMany({
      where,
      select: { id: true },
      distinct: ["taskId", "notification_inviteId"],
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!selectedRows.length) return [];
    return client.notification.findMany({
      include: notificationInboxInclude(userId, withCachedDescription),
      where: { AND: [{ id: { in: selectedRows.map(({ id }) => id) } }, where] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      relationLoadStrategy: "join",
    });
  }
  const selectedRows = await client.$queryRaw<{ id: number }[]>(Prisma.sql`
    SELECT selected.id
    FROM (
      SELECT DISTINCT ON (n."taskId", n."notification_inviteId")
        n.id,
        n."createdAt"
      FROM "Notification" AS n
      INNER JOIN "Task" AS t ON t.id = n."taskId"
      WHERE ${visibleInboxSql(userId)}
      ORDER BY
        n."taskId",
        n."notification_inviteId",
        n."createdAt" DESC,
        n.id DESC
    ) AS selected
    ORDER BY selected."createdAt" DESC, selected.id DESC
  `);

  if (!selectedRows.length) return [];
  const notifications = await client.notification.findMany({
    include: notificationInboxInclude(userId, withCachedDescription),
    where: {
      AND: [
        { id: { in: selectedRows.map(({ id }) => id) } },
        visibleUserInboxWhere(userId),
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    relationLoadStrategy: "join",
  });
  return notifications;
}

const getRecentInboxActorActivity = (userId: number, agentId?: string | null, teamScope?: AgentTokenTeamScope | null) => {
  if ((teamScope != null || (agentId && agentScopeEnforced()))) {
    return prisma.notification.findMany({
      where: { AND: [visibleUserInboxWhere(userId), notificationBoardAccessWhere(userId, agentId, teamScope)] },
      select: { taskId: true, type: true, fromAgentId: true, fromUserId: true, createdAt: true },
      distinct: ["taskId", "type", "fromAgentId", "fromUserId"],
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }
  return prisma.$queryRaw<InboxActorActivityRow[]>(Prisma.sql`
    SELECT DISTINCT ON (n."taskId", n."type", n."fromAgentId", n."fromUserId")
      n."taskId" AS "taskId",
      n."type" AS "type",
      n."fromAgentId" AS "fromAgentId",
      n."fromUserId" AS "fromUserId",
      n."createdAt" AS "createdAt"
    FROM "Notification" AS n
    INNER JOIN "Task" AS t ON t.id = n."taskId"
    WHERE ${visibleInboxSql(userId)}
    ORDER BY
      n."taskId",
      n."type",
      n."fromAgentId",
      n."fromUserId",
      n."createdAt" DESC,
      n.id DESC
  `);
};

const notificationGetAll = async (
  userId: string | string[],
  options: { withCachedDescription?: boolean } = {},
  agentId?: string | null,
  teamScope?: AgentTokenTeamScope | null,
) => {
  const parsedUserId = parseInt(userId as string);
  try {
    const inboxWhere: Prisma.NotificationWhereInput = agentId || teamScope != null
      ? { AND: [visibleUserInboxWhere(parsedUserId), notificationBoardAccessWhere(parsedUserId, agentId, teamScope)] }
      : visibleUserInboxWhere(parsedUserId);
    const includeAgentWaiting = Boolean(agentId);
    const [
      notifications,
      actorActivityRows,
      directReplyRows,
      hyperAiInvites,
      waitingTasks,
      userSetting,
      needsYouEnabled,
    ] = await Promise.all([
      getInboxNotifications(parsedUserId, prisma, options, agentId, teamScope),
      getRecentInboxActorActivity(parsedUserId, agentId, teamScope),
      prisma.notification.findMany({
        where: { ...inboxWhere, directReply: true },
        select: { taskId: true, type: true, fromAgentId: true },
        distinct: ["taskId", "type", "fromAgentId"],
      }),
      prisma.notification.findMany({
        where: {
          userId: generalConfig.hyperAiId,
          fromUserId: parsedUserId,
          type: "Mentioned",
          taskId: { not: null },
          ...(agentId || teamScope != null ? { AND: [notificationBoardAccessWhere(parsedUserId, agentId, teamScope)] } : {}),
        },
        select: { taskId: true },
        distinct: ["taskId"],
      }),
      prisma.task.findMany({
        where: {
          ...(includeAgentWaiting
            ? { OR: [{ waitingOnUserId: parsedUserId }, { waitingOnAgentId: agentId }] }
            : { waitingOnUserId: parsedUserId }),
          status: "Normal",
          project: { AND: [{ status: "Normal" }, projectContentAccessWhere(parsedUserId, agentId, teamScope)] },
        },
        orderBy: { waitingOnSetAt: "asc" },
        select: {
          ...inboxTaskSelect(parsedUserId),
          _count: undefined,
          notifications: {
            where: { userId: parsedUserId, agentId: null, status: "Archive", archivedAt: { not: null } },
            orderBy: { archivedAt: "desc" },
            take: 1,
            select: { archivedAt: true, needsYouSource: true },
          },
          project: {
            select: {
              id: true,
              title: true,
              name: true,
              teamId: true,
              stalenessEnabled: true,
              section: { where: { deleted: false }, select: { section_title: true, isDone: true } },
            },
          },
          user: {
            select: {
              id: true,
              displayName: true,
              photoURL: true,
              email: true,
            },
          },
        },
        relationLoadStrategy: "join",
      }),
      prisma.userSetting.findUnique({
        where: { userId: parsedUserId },
        select: { notificationMatrix: true },
      }),
      !agentId && Promise.resolve(false),
    ]);
    const waitingTaskCommentCountsPromise = userCommentCountsByTaskId(waitingTasks.map((task) => task.id));
    const humanFacingCommentRowsPromise = actorActivityRows.some((row) => row.type === "Comment" && row.fromAgentId)
      ? prisma.notification.findMany({
          where: {
            ...inboxWhere,
            type: "Comment",
            taskId: { in: notifications.flatMap((row) => row.taskId == null ? [] : [row.taskId]) },
            fromAgentId: { not: null },
            task: { assignees: { some: { userId: parsedUserId, agentId: null } } },
            comment: { kind: { in: ["question", "qa", "done"] } },
          },
          include: {
            comment: { select: { id: true, text: true, kind: true } },
            fromUser: { select: { displayName: true, photoURL: true } },
            fromAgent: { select: { displayName: true, photoURL: true } },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          distinct: ["taskId", "fromAgentId"],
          relationLoadStrategy: "join",
        })
      : Promise.resolve([]);
    const activeNotificationTypeRows = normalizeInboxActorActivityRows(
      actorActivityRows,
    );
    const splitsNoImportant = getSplitsNoImportant(
      userSetting?.notificationMatrix
    );
    const showImportantSplit = getShowImportantSplit(
      userSetting?.notificationMatrix
    );
    const pageAgentIds = agentIdsRequiringImportantPermission(
      activeNotificationTypeRows,
      directReplyRows,
      notifications,
    );
    const pageUserIds = activeNotificationTypeRows.flatMap((row) =>
      row.fromUserId != null ? [row.fromUserId] : []
    );
    const waitingOnSetByUserIds = waitingTasks.flatMap((task) =>
      task.waitingOnSetById ? [task.waitingOnSetById] : []
    );
    const actorAndWaitingUserIds = Array.from(
      new Set([...pageUserIds, ...waitingOnSetByUserIds])
    );
    const taskIds = Array.from(
      new Set(
        notifications
          .map((notification) => notification.taskId)
          .filter(
            (taskId): taskId is number =>
              typeof taskId === "number" && Number.isFinite(taskId)
          )
      )
    );

    const [actorEnrichment, counts, waitingTaskCommentCounts] = await Promise.all([
      (async () => {
        const [pageAgents, actorAndWaitingUsers, humanFacingCommentRows] = await Promise.all([
          pageAgentIds.length
            ? prisma.agent.findMany({
                where: { id: { in: pageAgentIds } },
                select: {
                  id: true,
                  permissions: true,
                  displayName: true,
                  photoURL: true,
                },
              })
            : Promise.resolve([]),
          actorAndWaitingUserIds.length
            ? prisma.user.findMany({
                where: { id: { in: actorAndWaitingUserIds } },
                select: { id: true, displayName: true, photoURL: true, email: true },
              })
            : Promise.resolve([]),
          humanFacingCommentRowsPromise,
        ]);
        const mutedAgentIds = new Set(
          pageAgents
            .filter(
              (agent) =>
                (agent.permissions as AgentScopes | null)?.postsToImportant === false
            )
            .map((agent) => agent.id)
        );
        const directReplyTypesByTaskId = directReplyTypesByTask(
          directReplyRows,
          mutedAgentIds,
        );

        const usersById = new Map(
          actorAndWaitingUsers.map((user) => [user.id, user])
        );
        const humanFacingCommentsByTask = new Map<number, (typeof humanFacingCommentRows)[number]>();
        for (const row of humanFacingCommentRows) {
          if (row.taskId != null && row.fromAgentId && !mutedAgentIds.has(row.fromAgentId) &&
            !humanFacingCommentsByTask.has(row.taskId)) {
            humanFacingCommentsByTask.set(row.taskId, row);
          }
        }
        const waitingOnSetByUserMap = usersById;
        const agentsById = new Map(pageAgents.map((agent) => [agent.id, agent]));

        const hyperAiInvitedTaskIds = new Set(
          hyperAiInvites.map((invite) => invite.taskId)
        );
        const activeNotificationTypesByTaskId: Record<number, NotificationType[]> = {};
        const humanAuthoredTypes = new Set<string>();
        const agentAuthoredTypes = new Set<string>();
        const mutedAuthoredTypes = new Set<string>();
        const nonMutedAuthoredTypes = new Set<string>();
        for (const row of activeNotificationTypeRows) {
          if (row.taskId == null) continue;
          activeNotificationTypesByTaskId[row.taskId] ??= [];
          if (!activeNotificationTypesByTaskId[row.taskId].includes(row.type)) {
            activeNotificationTypesByTaskId[row.taskId].push(row.type);
          }
          const key = `${row.taskId}:${row.type}`;
          const byAgent =
            !!row.fromAgentId ||
            (row.fromUserId === generalConfig.hyperAiId &&
              !hyperAiInvitedTaskIds.has(row.taskId));
          (byAgent ? agentAuthoredTypes : humanAuthoredTypes).add(key);
          if (row.fromAgentId && mutedAgentIds.has(row.fromAgentId)) {
            mutedAuthoredTypes.add(key);
          } else {
            nonMutedAuthoredTypes.add(key);
          }
        }
        const agentOnlyTypesByTaskId: Record<number, NotificationType[]> = {};
        const mutedTypesByTaskId: Record<number, NotificationType[]> = {};
        for (const [taskId, types] of Object.entries(activeNotificationTypesByTaskId)) {
          agentOnlyTypesByTaskId[Number(taskId)] = types.filter(
            (type) =>
              agentAuthoredTypes.has(`${taskId}:${type}`) &&
              !humanAuthoredTypes.has(`${taskId}:${type}`) &&
              !(type === "Comment" && humanFacingCommentsByTask.has(Number(taskId)))
          );
          mutedTypesByTaskId[Number(taskId)] = types.filter(
            (type) =>
              mutedAuthoredTypes.has(`${taskId}:${type}`) &&
              !nonMutedAuthoredTypes.has(`${taskId}:${type}`)
          );
        }
        const recentActorsByTaskId = buildRecentInboxActors({
          activity: activeNotificationTypeRows,
          agentsById,
          usersById,
        });
        const notificationsWithDirectReplies = notifications.map((notification) => {
          const directReplyState = directReplyStateForNotification(
            notification,
            directReplyTypesByTaskId,
            mutedAgentIds,
          );

          return {
            ...notification,
            ...directReplyState,
          };
        });

        const notificationsWithActors = notificationsWithDirectReplies.map((notification) => {
          const nudgedAt = notification.task?.staleNudgedAt?.getTime();
          const latestActivity = notification.task
            ? Math.max(
                notification.task.sectionChangedAt.getTime(),
                (notification.task.lastCommentAt ?? notification.task.createdAt).getTime(),
              )
            : null;
          const staleNudgeDays =
            notification.type === "TaskReminder" &&
            notification.fromUserId === generalConfig.hyperAiId &&
            nudgedAt &&
            latestActivity !== null &&
            latestActivity <= nudgedAt &&
            notification.createdAt.getTime() >= nudgedAt &&
            notification.createdAt.getTime() - nudgedAt < 300_000
              ? Math.floor((nudgedAt - latestActivity) / 86_400_000)
              : undefined;

          return {
            ...notification,
            activeNotificationTypes: notification.taskId == null
              ? [notification.type]
              : activeNotificationTypesByTaskId[notification.taskId] ?? [notification.type],
            agentOnlyTypes: notification.taskId == null
              ? (notification.fromAgentId ? [notification.type] : [])
              : agentOnlyTypesByTaskId[notification.taskId] ?? [],
            mutedTypes: notification.taskId == null
              ? (notification.fromAgentId && mutedAgentIds.has(notification.fromAgentId)
                  ? [notification.type]
                  : [])
              : mutedTypesByTaskId[notification.taskId] ?? [],
            recentActors: notification.taskId ? recentActorsByTaskId[notification.taskId] : undefined,
            ...(staleNudgeDays === undefined ? {} : { staleNudgeDays }),
          };
        });

        const splitPickOrder: NotificationType[] = [
          ...inboxConfig.mentionedSplit,
          ...inboxConfig.importantSplit,
          ...inboxConfig.reactionSplit,
          ...inboxConfig.statusSplits,
        ] as NotificationType[];
        const earningTypeOf = (notification: (typeof notificationsWithActors)[number]) => {
          const activeTypes = notification.activeNotificationTypes;
          const agentOnly = notification.agentOnlyTypes ?? [];
          const muted = notification.mutedTypes ?? [];
          const directReplyTypes = notification.directReplyTypes ?? [];
          const isChore = (type: NotificationType) =>
            !directReplyTypes.includes(type) &&
            ((agentOnly.includes(type) &&
              (inboxConfig.agentSplitTypes as string[]).includes(type)) ||
              muted.includes(type));
          return (
            splitPickOrder.find((type) => activeTypes.includes(type) && !isChore(type)) ??
            splitPickOrder.find((type) => activeTypes.includes(type))
          );
        };
        const swapWanted = new Map<number, NotificationType>();
        for (const notification of notificationsWithActors) {
          if (notification.taskId == null) continue;
          const earningType = earningTypeOf(notification);
          if (earningType && earningType !== notification.type) {
            swapWanted.set(notification.taskId, earningType);
          }
        }
        const earnerRows = swapWanted.size
          ? await prisma.notification.findMany({
              where: {
                ...inboxWhere,
                taskId: { in: Array.from(swapWanted.keys()) },
                type: { in: Array.from(new Set(swapWanted.values())) },
              },
              orderBy: { createdAt: "desc" },
              distinct: ["taskId", "type", "fromAgentId"],
              include: {
                comment: { select: { id: true, text: true, kind: true } },
                fromUser: { select: { displayName: true, photoURL: true } },
                fromAgent: { select: { displayName: true, photoURL: true } },
              },
              relationLoadStrategy: "join",
            })
          : [];
        return {
          notificationsWithActors,
          earnerRows,
          humanFacingCommentsByTask,
          swapWanted,
          mutedAgentIds,
          mutedTypesByTaskId,
          waitingOnSetByUserMap,
        };
      })(),
      (async () => {
        const unreadCountByTaskId = new Map<number, number>();
        if (taskIds.length) {
          const readStates = await prisma.taskReadState.findMany({
            where: {
              userId: parsedUserId,
              taskId: { in: taskIds },
            },
            select: {
              taskId: true,
              lastReadAt: true,
            },
          });

          const taskIdsWithReadState = new Set(
            readStates.map((readState) => readState.taskId)
          );
          const taskIdsWithoutReadState = taskIds.filter(
            (taskId) => !taskIdsWithReadState.has(taskId)
          );

          const rsTaskIds = readStates.map((readState) => readState.taskId);
          const rsLastReadAts = readStates.map((readState) => readState.lastReadAt);
          const [unreadCommentCounts, unreadNotificationCounts] =
            await Promise.all([
            readStates.length
              ? typeof prisma.$queryRaw === "function"
                ? (await prisma.$queryRaw<{ taskId: number; count: number }[]>`
                    SELECT rs."taskId", counts."cnt"::int AS "count"
                    FROM unnest(${rsTaskIds}::int[], ${rsLastReadAts}::timestamptz[]) AS rs("taskId", "lastReadAt")
                    CROSS JOIN LATERAL (
                      SELECT COUNT(*)::int AS "cnt"
                      FROM "Comment" c
                      WHERE c."taskId" = rs."taskId"
                        AND c."createdAt" > rs."lastReadAt"
                        AND c."activity" IS NULL
                        AND (
                          c."creatorId" IS NULL
                          OR c."creatorId" <> ${parsedUserId}
                          OR c."agentId" IS NOT NULL
                        )
                    ) AS counts
                    WHERE counts."cnt" > 0
                  `).map((row) => ({ taskId: row.taskId, count: row.count }))
                : prisma.comment.groupBy({
                    by: ["taskId"],
                    where: {
                      AND: [
                        {
                          OR: readStates.map((readState) => ({
                            taskId: readState.taskId,
                            createdAt: { gt: readState.lastReadAt },
                          })),
                        },
                        {
                          OR: [
                            { creatorId: null },
                            { creatorId: { not: parsedUserId } },
                            { agentId: { not: null } },
                          ],
                        },
                      ],
                      activity: { equals: Prisma.DbNull },
                    },
                    _count: { _all: true },
                  }).then((rows) =>
                    rows.map((row) => ({ taskId: row.taskId, count: row._count._all })),
                  )
              : Promise.resolve([] as { taskId: number; count: number }[]),
            taskIdsWithoutReadState.length
              ? prisma.notification.groupBy({
                  by: ["taskId"],
                  where: {
                    status: "Normal",
                    userId: parsedUserId,
                    agentId: null,
                    seen: false,
                    taskId: { in: taskIdsWithoutReadState },
                    NOT: visibleUserInboxWhere(parsedUserId).NOT,
                    ...(agentId || teamScope != null ? { AND: [notificationBoardAccessWhere(parsedUserId, agentId, teamScope)] } : {}),
                  },
                  _count: { _all: true },
                })
              : Promise.resolve([]),
          ]);

          unreadCommentCounts.forEach((row) => {
            unreadCountByTaskId.set(row.taskId, row.count);
          });

          unreadNotificationCounts.forEach((row) => {
            if (row.taskId != null) {
              unreadCountByTaskId.set(row.taskId, row._count._all);
            }
          });
        }

        return { unreadCountByTaskId };
      })(),
      waitingTaskCommentCountsPromise,
    ]);
    const blockedTasks = waitingTasks.map((task) => ({
      ...task,
      _count: { comments: waitingTaskCommentCounts.get(task.id) ?? 0 },
    }));
    const {
      earnerRows,
      humanFacingCommentsByTask,
      swapWanted,
      mutedAgentIds,
      mutedTypesByTaskId,
      waitingOnSetByUserMap,
    } = actorEnrichment;
    const { unreadCountByTaskId } = counts;
    const enrichedNotifications = actorEnrichment.notificationsWithActors.map((notification) => ({
      ...notification,
      ...(typeof notification.taskId === "number" && Number.isFinite(notification.taskId)
        ? {
            unreadCount: unreadCountByTaskId.get(notification.taskId) ?? 0,
          }
        : {}),
    }));
    type EarnerRow = (typeof earnerRows)[number];
    const earnersByTaskAndType = new Map<string, EarnerRow>();
    for (const earner of earnerRows) {
      if (earner.taskId == null) continue;
      if (
        earner.fromAgentId &&
        mutedAgentIds.has(earner.fromAgentId) &&
        !mutedTypesByTaskId[earner.taskId]?.includes(earner.type)
      ) continue;
      const key = `${earner.taskId}:${earner.type}`;
      if (!earnersByTaskAndType.has(key)) earnersByTaskAndType.set(key, earner);
    }
    const displayedNotifications = enrichedNotifications.map((notification) => {
      if (notification.taskId == null) return notification;
      const wantedType = swapWanted.get(notification.taskId) ?? notification.type;
      const defaultEarner = wantedType !== notification.type
        ? earnersByTaskAndType.get(`${notification.taskId}:${wantedType}`)
        : notification;
      const humanFacingComment = wantedType === "Comment" && defaultEarner?.fromAgentId
        ? humanFacingCommentsByTask.get(notification.taskId)
        : undefined;
      const earner = humanFacingComment ?? defaultEarner;
      if (!earner || earner === notification) return notification;
      const earnerActor = earner.fromAgent
        ? { displayName: earner.fromAgent.displayName ?? "", photoURL: earner.fromAgent.photoURL ?? null }
        : earner.fromUser
          ? { displayName: earner.fromUser.displayName ?? "", photoURL: earner.fromUser.photoURL ?? null }
          : null;
      const recentActors = earnerActor
        ? [
            earnerActor,
            ...(notification.recentActors ?? []).filter(
              (actor) => actor.displayName !== earnerActor.displayName
            ),
          ].slice(0, 2)
        : notification.recentActors;
      return {
        ...notification,
        type: earner.type,
        comment: earner.comment,
        commentId: earner.commentId,
        needsYouScore: earner.needsYouScore,
        needsYouReason: earner.needsYouReason,
        needsYouSource: earner.needsYouSource,
        fromUserId: earner.fromUserId,
        fromUser: earner.fromUser,
        fromAgentId: earner.fromAgentId,
        fromAgent: earner.fromAgent,
        directReply: notification.directReply,
        recentActors,
        earnedAt: earner.createdAt,
      };
    });

    const dismissedBlockedTasks = blockedTasks.filter((task) =>
      task.notifications.some((notification) =>
        notification.archivedAt && notification.archivedAt >= (task.waitingOnSetAt ?? task.createdAt)
      )
    );
    const blockedInboxArchive = dismissedBlockedTasks.length > 0;
    const dismissedBlockedTaskIds = new Set(blockedInboxArchive ? dismissedBlockedTasks.map((task) => task.id) : []);
    const blockedByYouRows = blockedTasks.filter((task) => needsYouEnabled || !dismissedBlockedTaskIds.has(task.id))
      .map(({ notifications: archivedNotifications, ...task }) => {
      const fromUser =
        (task.waitingOnSetById
          ? waitingOnSetByUserMap.get(task.waitingOnSetById)
          : undefined) ?? task.user;
      return {
        id: `-${task.id}`,
        waitingOnSynthetic: true,
        needsYouOnly: dismissedBlockedTaskIds.has(task.id),
        needsYouSource: archivedNotifications[0]?.needsYouSource,
        type: "TaskReminder" as const,
        activeNotificationTypes: ["TaskReminder" as const],
        status: "Normal",
        seen: true,
        userId: parsedUserId,
        user: fromUser,
        createdAt: task.waitingOnSetAt ?? task.createdAt,
        project: task.project,
        projectId: task.projectId,
        task,
        taskId: task.id,
        fromUserId: fromUser.id,
        fromUser,
        agentId: null,
        fromAgentId: null,
      };
    });
    const quietRows = await markQuietAgentMentions(prisma, parsedUserId, displayedNotifications);
    const inboxRows = [...quietRows, ...blockedByYouRows].map((notice) => needsYouEnabled ? { ...notice, needsYouEnabled: true } : notice);

    const structuredData = getInboxTabs(
      inboxRows,
      splitsNoImportant,
      showImportantSplit
    )

    return ({
      status: 200,
      json: {
        structuredData,
        notifications: inboxRows,
        splitsNoImportant,
        showImportantSplit,
      }
    })
  } catch (error) {
    console.log(error);
    return ({
      status: 500,
      json: []
    })
  }
};

export default notificationGetAll;
