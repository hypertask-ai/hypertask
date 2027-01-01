import type { Prisma } from "@prisma/client";
import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import { decryptSecret } from "@/lib/crypto/byokCipher";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  createGoogleCalendar,
  deleteGoogleCalendarEvent,
  googleCalendarEventBody,
  googleCalendarEventId,
  googleCalendarTaskFingerprint,
  googleCalendarExists,
  insertGoogleCalendarEvent,
  listGoogleCalendarEvents,
  revokeGoogleToken,
  throwAfterGoogleCalendarCleanup,
  updateGoogleCalendarEvent,
  type GoogleCalendarTask,
} from "./client";
import {
  getGoogleCalendarAccessTokenUnlocked,
  GoogleCalendarLockLostError,
  type GoogleCalendarLease,
  withGoogleCalendarUserLock,
} from "./connection";

const CONNECTIONS_PER_SWEEP = 1;
const CONNECTION_CANDIDATES_PER_SWEEP = 20;
const MAX_TASKS_PER_CALENDAR = 10_000;
const OPERATIONS_PER_CONNECTION = 20;
const RETRYABLE_SYNC_ERROR = "Calendar updates failed. Hypertask will retry.";

const syncConnectionSelect = {
  calendarId: true,
  cleanupPending: true,
  disconnectRequestedAt: true,
  encryptedRefreshToken: true,
  syncEnabled: true,
  userId: true,
} satisfies Prisma.GoogleCalendarConnectionSelect;

class GoogleCalendarSyncPausedError extends Error {}
class GoogleCalendarSweepDeadlineError extends Error {}
class GoogleCalendarCleanupStaleError extends Error {}

type CleanupIdentity = {
  disconnectRequestedAt: Date | null;
  encryptedRefreshToken: string;
  userId: UserId;
};

type DisconnectedConnection = CleanupIdentity & { disconnectRequestedAt: Date };
type SyncTarget = { calendarId: string; userId: UserId };

function cleanupFence(connection: CleanupIdentity) {
  return {
    cleanupPending: true,
    disconnectRequestedAt: connection.disconnectRequestedAt,
    encryptedRefreshToken: connection.encryptedRefreshToken,
    userId: connection.userId,
  };
}

async function assertCleanupStillPending(
  connection: CleanupIdentity,
): Promise<void> {
  const current = await prisma.googleCalendarConnection.findUnique({
    where: { userId: connection.userId },
    select: {
      cleanupPending: true,
      disconnectRequestedAt: true,
      encryptedRefreshToken: true,
    },
  });
  if (
    !current ||
    !current.cleanupPending ||
    current.encryptedRefreshToken !== connection.encryptedRefreshToken ||
    (current.disconnectRequestedAt?.getTime() ?? null) !==
      (connection.disconnectRequestedAt?.getTime() ?? null)
  ) {
    throw new GoogleCalendarCleanupStaleError();
  }
}

async function runGoogleCalendarOperations(
  operations: Array<() => Promise<void>>,
): Promise<void> {
  const results = await Promise.allSettled(
    operations.map((operation) => operation()),
  );
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failure) throw failure.reason;
}

async function revokeAndDeleteDisconnectedConnection(
  connection: DisconnectedConnection,
  lease: GoogleCalendarLease,
): Promise<void> {
  lease.assertOwned();
  await assertCleanupStillPending(connection);
  try {
    await revokeGoogleToken(decryptSecret(connection.encryptedRefreshToken));
  } catch (error) {
    console.error("Google Calendar token revocation failed", error);
    lease.assertOwned();
    await prisma.googleCalendarConnection.updateMany({
      where: cleanupFence(connection),
      data: { syncError: "Google disconnect failed. Hypertask will retry." },
    });
    return;
  }
  lease.assertOwned();
  await prisma.googleCalendarConnection.deleteMany({
    where: cleanupFence(connection),
  });
}

async function cleanupConnection(
  connection: CleanupIdentity & SyncTarget,
  accessToken: string,
  lease: GoogleCalendarLease,
): Promise<void> {
  await assertCleanupStillPending(connection);
  const managed = await listGoogleCalendarEvents(
    connection.calendarId,
    accessToken,
    true,
    fetch,
    lease.assertOwned,
  );
  await assertCleanupStillPending(connection);
  const batch = managed
    .filter((event): event is typeof event & { id: string } =>
      Boolean(event.id),
    )
    .slice(0, OPERATIONS_PER_CONNECTION);
  await runGoogleCalendarOperations(
    batch.map((event) => async () => {
      lease.assertOwned();
      await assertCleanupStillPending(connection);
      await deleteGoogleCalendarEvent(
        connection.calendarId,
        accessToken,
        event.id,
      );
      lease.assertOwned();
    }),
  );
  lease.assertOwned();
  await assertCleanupStillPending(connection);
  const managedWithIds = managed.filter((event) => Boolean(event.id));
  if (managedWithIds.length > batch.length) {
    await prisma.googleCalendarConnection.updateMany({
      where: cleanupFence(connection),
      data: { syncError: null },
    });
    return;
  }
  const disconnectRequestedAt = connection.disconnectRequestedAt;
  if (disconnectRequestedAt) {
    await revokeAndDeleteDisconnectedConnection(
      { ...connection, disconnectRequestedAt },
      lease,
    );
    return;
  }
  await prisma.googleCalendarConnection.updateMany({
    where: cleanupFence(connection),
    data: { cleanupPending: false, lastSyncedAt: new Date(), syncError: null },
  });
}

async function loadDesiredTasks(
  userId: UserId,
  lease: GoogleCalendarLease,
): Promise<GoogleCalendarTask[]> {
  const tasks: GoogleCalendarTask[] = [];
  let cursor: number | undefined;
  while (true) {
    const page = await prisma.task.findMany({
      where: {
        assignees: { some: { userId, agentId: null } },
        dueDate: { not: null },
        project: { is: getProjectWhere(userId) },
        status: "Normal",
      },
      orderBy: { id: "asc" },
      take: 1000,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        dueDate: true,
        id: true,
        projectId: true,
        section: true,
        ticketNumber: true,
        title: true,
        uniqueIndex: true,
      },
    });
    lease.assertOwned();
    tasks.push(
      ...page.filter(
        (task): task is typeof task & { dueDate: Date; id: TaskId; projectId: ProjectId } =>
          task.dueDate !== null,
      ),
    );
    if (tasks.length > MAX_TASKS_PER_CALENDAR) {
      throw new GoogleCalendarSyncPausedError(
        `Calendar updates paused because more than ${MAX_TASKS_PER_CALENDAR.toLocaleString("en-US")} tasks have due dates.`,
      );
    }
    if (page.length < 1000) return tasks;
    cursor = page[page.length - 1]?.id;
    if (!cursor) return tasks;
  }
}

async function syncConnection(
  connection: SyncTarget,
  accessToken: string,
  lease: GoogleCalendarLease,
): Promise<void> {
  const [desiredTasks, remoteEvents] = await Promise.all([
    loadDesiredTasks(connection.userId, lease),
    listGoogleCalendarEvents(
      connection.calendarId,
      accessToken,
      true,
      fetch,
      lease.assertOwned,
    ),
  ]);
  lease.assertOwned();
  const desired = new Map(
    desiredTasks.map((task) => [googleCalendarEventId(task.id), task]),
  );
  const remote = new Map(
    remoteEvents
      .filter((event): event is typeof event & { id: string } =>
        Boolean(event.id),
      )
      .map((event) => [event.id, event]),
  );
  const operations: Array<() => Promise<void>> = [];

  for (const [eventId, task] of desired) {
    const event = remote.get(eventId);
    const fingerprint = event?.extendedProperties?.private?.fingerprint;
    if (!event) {
      operations.push(async () => {
        lease.assertOwned();
        await insertGoogleCalendarEvent(
          connection.calendarId,
          accessToken,
          googleCalendarEventBody(task),
        );
        lease.assertOwned();
      });
    } else if (
      event.status === "cancelled" ||
      fingerprint !== googleCalendarTaskFingerprint(task)
    ) {
      operations.push(async () => {
        lease.assertOwned();
        await updateGoogleCalendarEvent(
          connection.calendarId,
          accessToken,
          googleCalendarEventBody(task),
        );
        lease.assertOwned();
      });
    }
  }
  for (const eventId of remote.keys()) {
    if (!desired.has(eventId)) {
      operations.push(async () => {
        lease.assertOwned();
        await deleteGoogleCalendarEvent(
          connection.calendarId,
          accessToken,
          eventId,
        );
        lease.assertOwned();
      });
    }
  }

  await runGoogleCalendarOperations(
    operations.slice(0, OPERATIONS_PER_CONNECTION),
  );
  lease.assertOwned();
  await prisma.googleCalendarConnection.updateMany({
    where: {
      userId: connection.userId,
      syncEnabled: true,
      cleanupPending: false,
    },
    data:
      operations.length <= OPERATIONS_PER_CONNECTION
        ? { lastSyncedAt: new Date(), syncError: null }
        : { syncError: null },
  });
}

async function processConnection(
  userId: UserId,
  deadlineAt?: number,
): Promise<boolean> {
  const result = await withGoogleCalendarUserLock(
    userId,
    async (baseLease) => {
      const lease: GoogleCalendarLease = {
        assertOwned: () => {
          baseLease.assertOwned();
          if (deadlineAt && Date.now() >= deadlineAt) {
            throw new GoogleCalendarSweepDeadlineError();
          }
        },
      };
      try {
        const [connectionResult, userResult] = await Promise.allSettled([
          prisma.googleCalendarConnection.findUnique({
            where: { userId },
            select: { disconnectRequestedAt: true },
          }),
          prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
        ]);
        if (connectionResult.status === "rejected") throw connectionResult.reason;
        lease.assertOwned();
        const initialConnection = connectionResult.value;
        if (!initialConnection) return true;
        if (userResult.status === "rejected") throw userResult.reason;
        if (!userResult.value && !initialConnection.disconnectRequestedAt) {
          await prisma.googleCalendarConnection.update({
            where: { userId },
            data: {
              cleanupPending: true,
              disconnectRequestedAt: new Date(),
              syncEnabled: false,
            },
            select: { userId: true },
          });
        }
        const accessToken = await getGoogleCalendarAccessTokenUnlocked(
          userId,
          Date.now(),
          lease.assertOwned,
        );
        const refreshedConnection =
          await prisma.googleCalendarConnection.findUnique({
            where: { userId },
            select: syncConnectionSelect,
          });
        lease.assertOwned();
        if (!refreshedConnection) return true;
        let connection = refreshedConnection;
        if (!accessToken) {
          const disconnectRequestedAt = connection.disconnectRequestedAt;
          if (disconnectRequestedAt) {
            await revokeAndDeleteDisconnectedConnection(
              { ...connection, disconnectRequestedAt } as typeof connection & DisconnectedConnection,
              lease,
            );
          }
          return true;
        }
        const exists = await googleCalendarExists(
          connection.calendarId,
          accessToken,
        );
        lease.assertOwned();
        if (!exists) {
          const disconnectRequestedAt = connection.disconnectRequestedAt;
          if (disconnectRequestedAt) {
            await revokeAndDeleteDisconnectedConnection(
              { ...connection, disconnectRequestedAt } as typeof connection & DisconnectedConnection,
              lease,
            );
            return true;
          }
          if (connection.cleanupPending) {
            lease.assertOwned();
            await prisma.googleCalendarConnection.update({
              where: { userId },
              data: {
                cleanupPending: false,
                lastSyncedAt: new Date(),
                syncError: null,
              },
              select: { userId: true },
            });
            return true;
          }
          const calendar = await createGoogleCalendar(accessToken);
          try {
            lease.assertOwned();
            connection = await prisma.googleCalendarConnection.update({
              where: { userId },
              data: {
                calendarId: calendar.id,
                calendarSummary: calendar.summary,
              },
              select: syncConnectionSelect,
            });
          } catch (error) {
            await throwAfterGoogleCalendarCleanup(
              calendar.id,
              accessToken,
              error,
            );
          }
        }
        if (connection.cleanupPending || connection.disconnectRequestedAt) {
          await cleanupConnection(connection as typeof connection & CleanupIdentity, accessToken, lease);
        } else if (connection.syncEnabled) {
          await syncConnection(connection as typeof connection & SyncTarget, accessToken, lease);
        }
        return true;
      } catch (error) {
        if (error instanceof GoogleCalendarSweepDeadlineError) throw error;
        if (error instanceof GoogleCalendarCleanupStaleError) return false;
        console.error("Google Calendar sync failed", userId, error);
        if (error instanceof GoogleCalendarLockLostError) throw error;
        lease.assertOwned();
        await prisma.googleCalendarConnection.updateMany({
          where: { userId },
          data:
            error instanceof GoogleCalendarSyncPausedError
              ? { syncEnabled: false, syncError: error.message }
              : {
                  syncError: RETRYABLE_SYNC_ERROR,
                },
        });
        return false;
      }
    },
    false,
  );
  return result === true;
}

export async function sweepGoogleCalendarConnections({
  deadlineAt,
}: { deadlineAt?: number } = {}): Promise<number> {
  if (deadlineAt && Date.now() >= deadlineAt) return 0;
  const connections = await prisma.googleCalendarConnection.findMany({
    where: {
      OR: [
        { disconnectRequestedAt: { not: null } },
        { cleanupPending: true, syncError: null },
        { cleanupPending: true, syncError: RETRYABLE_SYNC_ERROR },
        { syncEnabled: true },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: CONNECTION_CANDIDATES_PER_SWEEP,
    select: { userId: true },
  });
  let processed = 0;
  for (const connection of connections) {
    if (deadlineAt && Date.now() >= deadlineAt) break;
    try {
      if (await processConnection(connection.userId as UserId, deadlineAt)) {
        processed += 1;
        if (processed >= CONNECTIONS_PER_SWEEP) break;
      }
    } catch (error) {
      if (error instanceof GoogleCalendarSweepDeadlineError) break;
      console.error("Google Calendar sync failed", connection.userId, error);
    }
  }
  return processed;
}
