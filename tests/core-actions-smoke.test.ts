import assert from "node:assert/strict";
import test from "node:test";

import type { AgentId, ProjectId, SectionId, TaskId, UserId } from "../src/lib/ids";
import {
  CORE_SMOKE_AGENT_NAME,
  CORE_SMOKE_TASK_TITLE,
  classifyUnexpectedResponse,
  runCoreActionsSmoke,
  type CoreActionsFixture,
} from "../src/lib/productionSmoke/coreActions";
import {
  decideCoreSmokeAccess,
  isProductionCoreSmokeRequest,
} from "../src/lib/productionSmoke/access";
import { silenceCoreSmokeEmail } from "../src/lib/productionSmoke/quietEmail";
import {
  CoreSmokeLockUnavailableError,
  CoreSmokeRunDeadlineError,
  withCoreSmokeLock,
  type CoreSmokeRedisClient,
} from "../src/lib/productionSmoke/lock";

const fixture: CoreActionsFixture = {
  projectId: 71 as ProjectId,
  taskId: 81 as TaskId,
  baseSectionId: 91 as SectionId,
  altSectionId: 92 as SectionId,
  userId: 6 as UserId,
  userDisplayName: "Smoke User",
  agentId: "00000000-0000-4000-8000-000000000001" as AgentId,
  agentDisplayName: CORE_SMOKE_AGENT_NAME,
};

test("the operations route admits only a user token with the exact fixture", () => {
  const user = { user: { id: fixture.userId }, agentId: null, teamScope: null };

  assert.deepEqual(decideCoreSmokeAccess(null, true), {
    ok: false,
    status: 401,
    error: "Unauthorized",
  });
  const agent = decideCoreSmokeAccess(
    { ...user, agentId: fixture.agentId },
    true,
  );
  assert.equal(agent.ok ? null : agent.status, 403);
  const emptyAgent = decideCoreSmokeAccess({ ...user, agentId: "" as AgentId }, true);
  assert.equal(emptyAgent.ok ? null : emptyAgent.status, 403);
  const mismatch = decideCoreSmokeAccess(user, false);
  assert.equal(mismatch.ok ? null : mismatch.status, 409);
  assert.equal(decideCoreSmokeAccess(user, true).ok, true);
});

test("the operations route refuses preview and malformed origins", () => {
  assert.equal(
    isProductionCoreSmokeRequest(
      "https://app.hypertask.ai/api/ops/core-actions-smoke",
    ),
    true,
  );
  assert.equal(
    isProductionCoreSmokeRequest(
      "https://preview.example/api/ops/core-actions-smoke",
    ),
    false,
  );
  assert.equal(isProductionCoreSmokeRequest("not a URL"), false);
});

test("classifies an invalid smoke origin as unrunnable", async () => {
  const result = await runCoreActionsSmoke({
    baseUrl: "not a URL",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-invalid-origin",
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "configure smoke origin");
});

test("rejects a run ID that stale-marker cleanup cannot parse", async () => {
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "invalid run id",
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "configure smoke run");
});

test("only structured application 500s can request rollback", () => {
  assert.equal(
    classifyUnexpectedResponse(500, { message: "route failed" }),
    "application",
  );
  assert.equal(classifyUnexpectedResponse(500, null), "unrunnable");
  assert.equal(
    classifyUnexpectedResponse(503, { message: "gateway failed" }),
    "unrunnable",
  );
  assert.equal(
    classifyUnexpectedResponse(429, { message: "rate limited" }),
    "unrunnable",
  );
});

test("the fixture lock retries, runs once, and releases its own lease", async () => {
  let now = 0;
  let attempts = 0;
  let releases = 0;
  const redis: CoreSmokeRedisClient = {
    async set() {
      attempts += 1;
      return attempts === 1 ? null : "OK";
    },
    async eval() {
      releases += 1;
      return 1;
    },
  };

  const value = await withCoreSmokeLock("71:81", async () => "ran", {
    redis,
    now: () => now,
    sleep: async (milliseconds) => {
      now += milliseconds;
    },
    acquireTimeoutMs: 500,
  });

  assert.equal(value, "ran");
  assert.equal(attempts, 2);
  assert.equal(releases, 1);
});

test("the fixture lock renews its token while work remains active", async () => {
  let renewals = 0;
  let releases = 0;
  const redis: CoreSmokeRedisClient = {
    async set() {
      return "OK";
    },
    async eval(_script, _keyCount, _key, _token, ttlMilliseconds) {
      if (ttlMilliseconds) renewals += 1;
      else releases += 1;
      return 1;
    },
  };

  await withCoreSmokeLock(
    "71:81",
    () => new Promise((resolve) => setTimeout(resolve, 12)),
    { redis, renewIntervalMs: 2 },
  );

  assert.ok(renewals > 0);
  assert.equal(releases, 1);
});

test("the fixture lock rejects a run when release no longer owns the lease", async () => {
  const redis: CoreSmokeRedisClient = {
    async set() {
      return "OK";
    },
    async eval() {
      return 0;
    },
  };

  await assert.rejects(
    withCoreSmokeLock("71:81", async () => "ran", { redis }),
    CoreSmokeLockUnavailableError,
  );
});

test("the fixture lock preserves a falsy error thrown by the run", async () => {
  const redis: CoreSmokeRedisClient = {
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    },
  };
  let outcome = "resolved";

  try {
    await withCoreSmokeLock(
      "71:81",
      async () => {
        throw undefined;
      },
      { redis },
    );
  } catch (error) {
    outcome = error === undefined ? "rejected undefined" : "rejected other";
  }

  assert.equal(outcome, "rejected undefined");
});

test("the fixture lock aborts work when lease renewal loses ownership", async () => {
  let releases = 0;
  const redis: CoreSmokeRedisClient = {
    async set() {
      return "OK";
    },
    async eval(_script, _keyCount, _key, _token, ttlMilliseconds) {
      if (ttlMilliseconds) return 0;
      releases += 1;
      return 1;
    },
  };

  await assert.rejects(
    withCoreSmokeLock(
      "71:81",
      (signal) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("lock loss did not abort the run")),
            100,
          );
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timeout);
              resolve("aborted");
            },
            { once: true },
          );
        }),
      { redis, renewIntervalMs: 2 },
    ),
    CoreSmokeLockUnavailableError,
  );
  assert.equal(releases, 0);
});

test("the fixture lock aborts work at its safe deadline", async () => {
  let releases = 0;
  const redis: CoreSmokeRedisClient = {
    async set() {
      return "OK";
    },
    async eval() {
      releases += 1;
      return 1;
    },
  };

  await assert.rejects(
    withCoreSmokeLock(
      "71:81",
      (signal) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("safe deadline did not abort the run")),
            100,
          );
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timeout);
              resolve("aborted");
            },
            { once: true },
          );
        }),
      { redis, runTimeoutMs: 2 },
    ),
    CoreSmokeLockUnavailableError,
  );
  assert.equal(releases, 1);
});

test("the fixture lock refuses a second run after its wait limit", async () => {
  let now = 0;
  let slept = 0;
  const redis: CoreSmokeRedisClient = {
    async set() {
      return null;
    },
    async eval() {
      return 0;
    },
  };

  await assert.rejects(
    withCoreSmokeLock("71:81", async () => "must not run", {
      redis,
      now: () => now,
      sleep: async (milliseconds) => {
        now += milliseconds;
        slept += milliseconds;
      },
      acquireTimeoutMs: 250,
    }),
    CoreSmokeLockUnavailableError,
  );
  assert.equal(slept, 250);
});

test("the fixture lock turns Redis acquisition errors into a stable failure", async () => {
  const redis: CoreSmokeRedisClient = {
    async set() {
      throw new Error("socket details that must not escape");
    },
    async eval() {
      return 0;
    },
  };

  await assert.rejects(
    withCoreSmokeLock("71:81", async () => "must not run", { redis }),
    (error) =>
      error instanceof CoreSmokeLockUnavailableError &&
      error.message ===
        "The core-action check could not acquire its fixture lock",
  );
});

function fakeApp(
  options: {
    challengeBoard?: boolean;
    failBoardBodyRead?: boolean;
    failDelete?: boolean;
    failOpenTask?: boolean;
    failRankRestore?: boolean;
    failSearch?: boolean;
    failColumns?: boolean;
    emptyColumns?: boolean;
    failUpdate?: boolean;
    columnsWithoutTarget?: boolean;
    loseCommentResponse?: boolean;
    omitCommentId?: boolean;
    otherSmokeMarkerAfter?: boolean;
    unrelatedAfterMarker?: boolean;
    rejectBoard?: boolean;
  } = {},
) {
  let commentResponseLost = false;
  const state = {
    sectionId: fixture.baseSectionId,
    section: "Baseline",
    ranking: "rank-original",
    assignees: [
      { agentId: fixture.agentId as string | null, userId: fixture.userId },
    ],
    comments: [] as Array<{
      id: number;
      text: string;
      activity?: object;
      creatorId?: number;
    }>,
    activities: [] as Array<{ id: number; text: string; activity: { type: string; data: object } }>,
    nextCommentId: 100,
    taskReads: 0,
    notifications: [] as any[],
  };

  const taskBody = () => ({
    id: fixture.taskId,
    projectId: fixture.projectId,
    userId: fixture.userId,
    title: CORE_SMOKE_TASK_TITLE,
    uniqueIndex: 1,
    sectionId: state.sectionId,
    section: state.section,
    ranking: state.ranking,
    assignees: state.assignees,
  });

  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.pathname === "/api/projects/boardTasks") {
      if (options.failBoardBodyRead) {
        const response = Response.json({});
        response.text = async () => {
          throw new Error("response stream ended");
        };
        return response;
      }
      if (options.challengeBoard) {
        return new Response("challenge", {
          status: 403,
          headers: { "x-vercel-mitigated": "challenge" },
        });
      }
      if (options.rejectBoard) return json({ message: "Unauthorized" }, 401);
      return json({
        project: { id: fixture.projectId },
        tasks: [taskBody()],
        allViews: [],
      });
    }
    if (url.pathname === "/api/tasks/single") {
      state.taskReads += 1;
      if (options.failOpenTask && state.taskReads === 3)
        return json({ message: "Internal server error" }, 500);
      const { assignees: _assignees, ...taskWithoutAssignees } = taskBody();
      return json(taskWithoutAssignees);
    }
    if (url.pathname === "/api/comments/getByTask") {
      return json({
        comments: [...state.comments, ...state.activities],
        lastReadAt: null,
        agentRunActivities: [],
      });
    }
    if (url.pathname === "/api/comments/create") {
      const comment = {
        id: state.nextCommentId++,
        text: body.text,
        creatorId: body.creatorId,
      };
      state.comments.push(comment);
      if (options.unrelatedAfterMarker) {
        state.comments.push({
          id: state.nextCommentId++,
          text: "A separate note",
        });
      }
      if (options.otherSmokeMarkerAfter) {
        state.comments.push({
          id: state.nextCommentId++,
          text: "<p>[core-actions-smoke:other-run] separate marker</p>",
          creatorId: fixture.userId,
        });
      }
      if (options.loseCommentResponse && !commentResponseLost) {
        commentResponseLost = true;
        throw new Error("connection closed after write");
      }
      return json(options.omitCommentId ? { text: comment.text } : comment);
    }
    if (url.pathname === "/api/comments/updateComment") {
      if (options.failUpdate)
        return json({ message: "update unavailable" }, 500);
      const comment = state.comments.find((item) => item.id === body.commentId);
      if (!comment) return json({ message: "comment missing" }, 404);
      comment.text = body.text;
      return json(comment);
    }
    if (url.pathname === "/api/comments/deleteCommentById") {
      if (options.failDelete)
        return json({ message: "delete unavailable" }, 500);
      if (state.activities.some((row) => row.id === body.id)) return json({ message: "You can only delete your own comments" }, 403);
      state.comments = state.comments.filter(
        (comment) => comment.id !== body.id,
      );
      return json({ message: "Comment deleted" });
    }
    if (url.pathname === "/api/tasks/moveTask") {
      state.sectionId = body.sectionId;
      state.section = body.section_title;
      if (options.failRankRestore && body.sectionId === fixture.altSectionId) {
        state.ranking = "rank-mutated";
      } else if (body.ranking && !options.failRankRestore) {
        state.ranking = body.ranking;
      }
      const newComment = {
        id: state.nextCommentId++,
        text: "",
        activity: {
          type: "TaskMove",
          data: {
            fromUserId: fixture.userId,
            fromSection: {
              sectionId:
                body.sectionId === fixture.baseSectionId
                  ? fixture.altSectionId
                  : fixture.baseSectionId,
            },
            toSection: { sectionId: body.sectionId },
          },
        },
      };
      state.activities.push(newComment);
      return json({ ...taskBody(), newComment });
    }
    if (url.pathname === "/api/assignees/assign") {
      if (body.intent === "assign") {
        state.assignees.push({ agentId: null, userId: fixture.userId });
        const activityId = state.nextCommentId++;
        state.activities.push({
          id: activityId,
          text: "",
          activity: {
            type: "TaskAssigned",
            data: {
              fromUserId: fixture.userId,
              toUser: { userId: fixture.userId },
              updatedStatus: "Assigned",
            },
          },
        });
        return json({
          body: state.assignees,
          assignStatus: "Assigned",
          assignmentOutcome: "created",
          activityCommentIds: [activityId],
        });
      }
      const removed = state.assignees.filter(
        (row) => row.userId === fixture.userId,
      );
      state.assignees = state.assignees.filter(
        (row) => row.userId !== fixture.userId,
      );
      const activityCommentIds: number[] = [];
      for (const row of removed) {
        const activityId = state.nextCommentId++;
        activityCommentIds.push(activityId);
        state.activities.push({
          id: activityId,
          text: "",
          activity: {
            type: "TaskAssigned",
            data: {
              fromUserId: fixture.userId,
              toUser: { userId: fixture.userId },
              updatedStatus: "Unassigned",
              ...(row.agentId ? { toAgent: { id: row.agentId } } : {}),
            },
          },
        });
      }
      return json({
        body: state.assignees,
        assignStatus: "Unassigned",
        assignmentOutcome:
          removed.length > 0 ? "removed" : "already-unassigned",
        activityCommentIds,
      });
    }
    if (url.pathname === "/api/section/getProjectSections") {
      if (options.failColumns)
        return json({ error: "Cannot read properties of null" }, 500);
      if (options.emptyColumns) return json([]);
      if (options.columnsWithoutTarget)
        return json([
          { id: fixture.baseSectionId, section_title: "Baseline", visibility: true },
        ]);
      return json([
        {
          id: fixture.baseSectionId,
          section_title: "Baseline",
          visibility: true,
        },
        {
          id: fixture.altSectionId,
          section_title: "Alternate",
          visibility: true,
        },
      ]);
    }
    if (url.pathname === "/api/search/document") {
      if (options.failSearch)
        return json({ message: "search unavailable" }, 500);
      return json({
        processedData: { All: [{ taskId: fixture.taskId }] },
        tabs: ["All"],
        status: 200,
      });
    }
    if (url.pathname === "/api/notifications/moveTaskToInbox") {
      state.notifications.push({ id: 201, taskId: fixture.taskId, projectId: fixture.projectId,
        userId: fixture.userId, fromUserId: fixture.userId, type: "TaskMovedToInbox", status: "Normal", archivedAt: null });
      return json({ message: "Success" });
    }
    if (url.pathname === "/api/notifications/getAll") {
      return json({ notifications: state.notifications.filter((row) => row.status === "Normal") });
    }
    if (url.pathname === "/api/notifications/getAllInbox") {
      return json(state.notifications.filter((row) => row.status === "Archive"));
    }
    if (url.pathname === "/api/tasks/getTask") {
      const notifications = state.notifications.filter((row) => row.status === "Normal");
      return json({ ...taskBody(), notifications, _count: { notifications: notifications.length } });
    }
    if (url.pathname === "/api/notifications/markAsDone") {
      const row = state.notifications.find((item) => item.id === Number(body.id));
      row.status = row.status === "Normal" ? "Archive" : "Normal";
      row.archivedAt = row.status === "Normal" ? null : "2026-10-03T00:00:00Z";
      return json(row);
    }
    if (url.pathname === "/api/notifications/(un)archiveBulk") {
      for (const row of state.notifications) {
        if (body.notificationIds.some((item: any) => item.notificationId === row.id)) row.status = body.status;
      }
      return json({ archivedCount: body.notificationIds.length });
    }
    return json({ message: `Unhandled ${url.pathname}` }, 500);
  };

  return { state, fetchImpl };
}

test("runs every core action and restores the fixture", async () => {
  const app = fakeApp();
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-pass",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.steps, [
    "open board",
    "open task",
    "load comments",
    "post comment and mention agent",
    "load move-to-column columns",
    "move task",
    "assign and unassign",
    "search",
    "inbox add task",
    "inbox list added task",
    "inbox task detail",
    "inbox task-page remove",
    "inbox verify task-page removal",
    "inbox undo task-page removal",
    "inbox verify task-page undo",
    "inbox row archive",
    "inbox verify row archive",
    "inbox undo row archive",
    "inbox verify row undo",
  ]);
  assert.equal(app.state.sectionId, fixture.baseSectionId);
  assert.equal(app.state.ranking, "rank-original");
  assert.deepEqual(app.state.assignees, []);
  assert.deepEqual(app.state.comments, []);
});

test("cleanup never sends authorless move activity to the delete route, which would answer 403", async () => {
  const app = fakeApp();
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session", fixture,
    runId: "run-authorless-activity", fetchImpl: app.fetchImpl,
  });
  assert.equal(result.ok, true, result.detail);
  assert.deepEqual(app.state.comments, []);
  assert.equal(app.state.activities.filter(({ activity }) => activity.type === "TaskMove").length, 2);
});

test("claims every Unassigned activity when userId unassign clears person and agent rows", async () => {
  const app = fakeApp();
  assert.equal(
    app.state.assignees.some((row) => row.agentId === fixture.agentId),
    true,
  );

  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-multi-unassign-activity",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(app.state.assignees, []);
  assert.deepEqual(app.state.comments, []);
});

test("an ephemeral fixture does not require ownership persistence", async () => {
  const app = fakeApp({ failUpdate: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-ephemeral",
    fetchImpl: app.fetchImpl,
    persistOwnership: false,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(app.state.comments, []);
});

test("reports the task-detail regression as the open-task action", async () => {
  const app = fakeApp({ failOpenTask: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-open-task-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "open task");
  assert.equal(result.status, 500);
});

test("reports a crashed move-to-column route as the columns action", async () => {
  const app = fakeApp({ failColumns: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-columns-crash",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "load move-to-column columns");
  assert.equal(result.status, 500);
  assert.equal(app.state.sectionId, fixture.baseSectionId);
  assert.deepEqual(app.state.comments, []);
});

test("reports an empty move-to-column list as the columns action", async () => {
  const app = fakeApp({ emptyColumns: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-columns-empty",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "load move-to-column columns");
  assert.match(result.detail, /column list was empty/);
  assert.equal(app.state.sectionId, fixture.baseSectionId);
});

test("a move-to-column list missing the move target fails the columns action", async () => {
  const app = fakeApp({ columnsWithoutTarget: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-columns-missing-target",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "load move-to-column columns");
  assert.match(result.detail, /missing a fixture column/);
  assert.equal(app.state.sectionId, fixture.baseSectionId);
});

test("restores all visible state after a failure that follows mutations", async () => {
  const app = fakeApp({ failSearch: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-late-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.action, "search");
  assert.equal(app.state.sectionId, fixture.baseSectionId);
  assert.equal(app.state.ranking, "rank-original");
  assert.deepEqual(app.state.assignees, []);
  assert.deepEqual(app.state.comments, []);
});

test("classifies a rejected test session as unrunnable and never mutates", async () => {
  const app = fakeApp({ rejectBoard: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=expired; nookies_user=user",
    fixture,
    runId: "run-auth-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "open board");
  assert.equal(app.state.sectionId, fixture.baseSectionId);
  assert.deepEqual(app.state.comments, []);
});

test("repairs an interrupted prior run before starting a new one", async () => {
  const app = fakeApp();
  app.state.sectionId = fixture.altSectionId;
  app.state.section = "Alternate";
  app.state.assignees.push({ agentId: null, userId: fixture.userId });
  app.state.comments.push({
    id: 50,
    text: "<p>[core-actions-smoke:stale] interrupted</p>",
    creatorId: fixture.userId,
  });
  app.state.activities.push({
    id: 51,
    text: "",
    activity: {
      type: "TaskMove",
      data: {
        fromUserId: fixture.userId,
        fromSection: { sectionId: fixture.baseSectionId },
        toSection: { sectionId: fixture.altSectionId },
      },
    },
  });

  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-after-interruption",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.equal(app.state.sectionId, fixture.baseSectionId);
  assert.deepEqual(app.state.assignees, []);
  assert.deepEqual(app.state.comments, []);
});

test("does not overwrite non-baseline fixture state without an owned marker", async () => {
  const app = fakeApp();
  app.state.sectionId = fixture.altSectionId;
  app.state.section = "Alternate";

  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-foreign-state",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "fixture baseline");
  assert.equal(app.state.sectionId, fixture.altSectionId);
});

test("treats a platform challenge as unrunnable", async () => {
  const app = fakeApp({ challengeBoard: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-challenged",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "open board");
});

test("treats a response-body transport failure as unrunnable", async () => {
  const app = fakeApp({ failBoardBodyRead: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-body-read-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "open board");
});

test("discovers and deletes a comment whose response was lost after the write", async () => {
  const app = fakeApp({ loseCommentResponse: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-lost-response",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "post comment and mentions");
  assert.deepEqual(app.state.comments, []);
});

test("deletes a created comment when its response omits the id", async () => {
  const app = fakeApp({ omitCommentId: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-missing-comment-id",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "post comment and mentions");
  assert.deepEqual(app.state.comments, []);
});

test("cleanup preserves a comment that does not belong to the smoke run", async () => {
  const app = fakeApp({ unrelatedAfterMarker: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-with-unrelated-comment",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(app.state.comments, [{ id: 101, text: "A separate note" }]);
});

test("cleanup preserves a different exact smoke marker", async () => {
  const app = fakeApp({ otherSmokeMarkerAfter: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-exact-marker",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(
    app.state.comments.map((comment) => comment.text),
    ["<p>[core-actions-smoke:other-run] separate marker</p>"],
  );
});

test("cleanup preserves another user's comment even when it copies the marker", async () => {
  const app = fakeApp({ unrelatedAfterMarker: true });
  app.state.comments.push({
    id: 99,
    text: "[core-actions-smoke:not-ours] copied text",
    creatorId: 999,
  });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-with-copied-marker",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.ok(app.state.comments.some((comment) => comment.creatorId === 999));
});

for (const phase of ["before delete", "after delete", "response body"] as const) {
  test(`cleanup retries a timeout ${phase} once with a fresh 15-second budget`, async (t) => {
    const app = fakeApp({ unrelatedAfterMarker: true });
    const budgets = new Map<AbortSignal, { controller: AbortController; milliseconds: number }>();
    t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
      const controller = new AbortController();
      budgets.set(controller.signal, { controller, milliseconds });
      return controller.signal;
    });
    const deletes: Array<{ id: number; signal: AbortSignal }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      if (new URL(String(input)).pathname !== "/api/comments/deleteCommentById") {
        return app.fetchImpl(input, init);
      }
      const id = JSON.parse(String(init?.body)).id;
      const signal = init!.signal as AbortSignal;
      deletes.push({ id, signal });
      if (deletes.length === 1) {
        const response = phase === "before delete" ? null : await app.fetchImpl(input, init);
        const fail = () => {
          budgets.get(signal)!.controller.abort(
            new DOMException("The operation was aborted due to timeout", "TimeoutError"),
          );
          signal.throwIfAborted();
          throw new Error("timeout did not abort");
        };
        if (phase === "response body") {
          response!.text = async () => fail();
          return response!;
        }
        return fail();
      }
      if (!app.state.comments.some((comment) => comment.id === id)) {
        return Response.json({ message: "Comment not found" }, { status: 404 });
      }
      return app.fetchImpl(input, init);
    };
    const result = await runCoreActionsSmoke({
      baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
      fixture, runId: "cleanup-timeout", fetchImpl,
    });

    assert.equal(result.ok, true);
    assert.equal(deletes.filter((attempt) => attempt.id === deletes[0].id).length, 2);
    assert.notEqual(deletes[0].signal, deletes[1].signal);
    assert.equal(deletes[0].signal.aborted, true);
    assert.equal(deletes[1].signal.aborted, false);
    assert.ok(deletes.every(({ signal }) => budgets.get(signal)?.milliseconds === 15_000));
    assert.deepEqual(app.state.comments.map((comment) => comment.text), ["A separate note"]);
    assert.ok(result.cleanup.includes("deleted run comments"));
  });
}

test("preflight also retries deleting an interrupted run's owned marker", async () => {
  const app = fakeApp();
  app.state.comments.push({
    id: 50, creatorId: fixture.userId,
    text: "<p>[core-actions-smoke:stale] interrupted</p>",
  });
  let attempts = 0;
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
    fixture, runId: "cleanup-preflight-timeout",
    fetchImpl: async (input, init) => {
      if (new URL(String(input)).pathname === "/api/comments/deleteCommentById" &&
        JSON.parse(String(init?.body)).id === 50) {
        attempts += 1;
        if (attempts === 1) throw new TypeError("fetch failed");
      }
      return app.fetchImpl(input, init);
    },
  });

  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
  assert.equal(app.state.comments.length, 0);
});

test("persistent cleanup transport failure stops after two attempts and never passes", async () => {
  const app = fakeApp();
  const deletedIds: number[] = [];
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
    fixture, runId: "cleanup-persistent-timeout",
    fetchImpl: async (input, init) => {
      if (new URL(String(input)).pathname === "/api/comments/deleteCommentById") {
        deletedIds.push(JSON.parse(String(init?.body)).id);
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      return app.fetchImpl(input, init);
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "unrunnable");
  assert.equal(result.action, "cleanup comment delete");
  assert.match(result.detail, /timeout/);
  assert.equal(deletedIds.length, 2);
  assert.equal(deletedIds[0], deletedIds[1]);
  assert.ok(app.state.comments.length > 0);
});

for (const status of [302, 401, 403, 429, 500, 503]) {
  test(`cleanup does not retry an HTTP ${status} response`, async () => {
    const app = fakeApp();
    let deletes = 0;
    const result = await runCoreActionsSmoke({
      baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
      fixture, runId: `cleanup-http-${status}`,
      fetchImpl: async (input, init) => {
        if (new URL(String(input)).pathname === "/api/comments/deleteCommentById") {
          deletes += 1;
          return Response.json({ message: "delete rejected" }, { status });
        }
        return app.fetchImpl(input, init);
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.action, "cleanup comment delete");
    assert.equal(result.status, status);
    assert.equal(deletes, 1);
  });
}

for (const deadline of [false, true]) {
  test(`cleanup ${deadline ? "can retry after the action deadline" : "never retries after losing its fixture lock"}`, async () => {
    const app = fakeApp();
    const controller = new AbortController();
    let deletes = 0;
    const result = await runCoreActionsSmoke({
      baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
      fixture, runId: "cleanup-cancellation", signal: controller.signal,
      fetchImpl: async (input, init) => {
        if (new URL(String(input)).pathname === "/api/comments/deleteCommentById") {
          deletes += 1;
          if (deletes === 1) {
            controller.abort(deadline
              ? new CoreSmokeRunDeadlineError("action deadline")
              : new CoreSmokeLockUnavailableError("fixture lock lost"));
            init!.signal!.throwIfAborted();
          }
          assert.equal(init!.signal!.aborted, false);
        }
        return app.fetchImpl(input, init);
      },
    });

    assert.equal(result.ok, deadline);
    if (deadline) {
      assert.ok(deletes > 1);
      assert.equal(app.state.comments.length, 0);
    } else {
      assert.equal(deletes, 1);
      assert.equal(result.kind, "unrunnable");
      assert.match(result.detail, /fixture lock lost/);
    }
  });
}

test("cleanup still verifies deletion after a successful retry", async () => {
  const app = fakeApp();
  let deletes = 0;
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai", cookieHeader: "test-session",
    fixture, runId: "cleanup-false-success",
    fetchImpl: async (input, init) => {
      if (new URL(String(input)).pathname === "/api/comments/deleteCommentById") {
        deletes += 1;
        if (deletes === 1) throw new TypeError("fetch failed");
        return Response.json({ message: "Comment deleted" });
      }
      return app.fetchImpl(input, init);
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "cleanup comments");
  assert.match(result.detail, /remained after cleanup/);
});

test("reports cleanup failure as the action that needs intervention", async () => {
  const app = fakeApp({ failDelete: true, failSearch: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-cleanup-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.kind, "application");
  assert.equal(result.action, "search");
  assert.match(result.detail, /cleanup failed at cleanup comment delete/);
  assert.ok(app.state.comments.length > 0);
});

test("reports a rank that cleanup could not restore", async () => {
  const app = fakeApp({ failRankRestore: true });
  const result = await runCoreActionsSmoke({
    baseUrl: "https://app.hypertask.ai",
    cookieHeader: "ht_session=signed; nookies_user=user",
    fixture,
    runId: "run-rank-restore-failure",
    fetchImpl: app.fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.action, "cleanup verify");
  assert.equal(app.state.ranking, "rank-mutated");
});

test("the smoke identity stops receiving notification email before a run", async () => {
  const writes: { where: { userId: number }; data: { notification: boolean } }[] = [];
  await silenceCoreSmokeEmail(fixture.userId, {
    userSetting: {
      updateMany: async (args) => {
        writes.push(args);
        return { count: 1 };
      },
    },
  });

  assert.deepEqual(writes, [
    { where: { userId: fixture.userId }, data: { notification: false } },
  ]);
});
