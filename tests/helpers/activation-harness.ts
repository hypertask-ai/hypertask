import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

const root = path.resolve(__dirname, "../..");
const nativeRequire = createRequire(__filename);

export function activationHarness() {
  const captures: any[] = [];
  const intentRows: any[] = [];
  const captureAttempts: any[] = [];
  const jobs: Promise<unknown>[] = [];
  const logs: any[] = [];
  let enabled = true;
  const disabledFlags = new Set<string>(["htpr-7292-shared-account-category"]);
  let failure: "capture" | "constructor" | "database" | "schedule" | null = null;
  const users = new Map<number, any>([[123, { id: 123, uid: "real_123", email: "member@example.test", displayName: "Member", joinedAt: new Date(0) }]]);
  const projects = new Map<number, any>([[15, { id: 15, ownerId: 123, title: "Board", teamId: "team", owner: users.get(123), team: { title: "Team" }, section: [] }]]);
  const sections = [{ id: 1, section_title: "Doing", isDone: false }, { id: 2, section_title: "Done", isDone: true }, { id: 3, section_title: "Delivered", isDone: true }, { id: 4, section_title: "Done", isDone: false }];
  const tasks = new Map<number, any>([[9, { id: 9, projectId: 15, sectionId: 1, section: "Doing", status: "Normal", userId: 123, title: "Task", updatedAt: new Date(0), uniqueIndex: 9 }]]);
  const invites: any[] = [];
  const members: any[] = [];
  const history: any[] = [];
  const matches = (row: any, where: any): boolean => {
    if (!where) return true;
    return Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === "OR") return value.some((part: any) => matches(row, part));
      if (key === "log" && typeof value === "object" && value?.startsWith) return row.log.startsWith(value.startsWith);
      if (key === "createdAt" && value?.lt) return !row.createdAt || row.createdAt < value.lt;
      return row[key] === value;
    });
  };
  const prisma: any = {
    user: { findUnique: async ({ where }: any) => { if (failure === "database") throw Error("mock database unavailable"); return users.get(where.id); } },
    logs: {
      findFirst: async ({ where }: any) => logs.find((row) => matches(row, where)) ?? null,
      create: async ({ data }: any) => { logs.push({ ...data, id: logs.length + 1, createdAt: data.createdAt ?? new Date() }); return logs.at(-1); },
    },
    project: {
      findUnique: async ({ where }: any) => projects.get(where.id),
      findFirst: async ({ where }: any) => projects.get(where.id),
      findMany: async ({ where }: any) => [...projects.values()].filter((row) => row.ownerId === where.ownerId),
      count: async ({ where }: any) => [...projects.values()].filter((row) => row.ownerId === where.ownerId).length,
      create: async ({ data }: any) => { const project = { ...data, id: 20 + projects.size, owner: users.get(data.ownerId), team: { title: "Team" } }; projects.set(project.id, project); return project; },
      update: async ({ where, data }: any) => Object.assign(projects.get(where.id), data),
      updateMany: async ({ where, data }: any) => {
        const ids = typeof where.id === "number" ? [where.id] : where.id.in;
        const rows = ids.map((id: number) => projects.get(id)).filter((row: any) => row && matches(row, { ...where, id: row.id }));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    },
    task: {
      findUnique: async ({ where }: any) => ({ ...tasks.get(where.id) }),
      update: async ({ where, data }: any) => { Object.assign(tasks.get(where.id), data, { updatedAt: new Date() }); return { ...tasks.get(where.id) }; },
    },
    section: {
      findMany: async ({ where }: any) => sections.filter((section: any) => {
        if (where.id?.in && !where.id.in.includes(section.id)) return false;
        if (where.projectId !== undefined && section.projectId !== where.projectId) return false;
        if (where.deleted !== undefined && (section.deleted ?? false) !== where.deleted) return false;
        return true;
      }),
      findFirst: async ({ where }: any) => sections.find((section) => section.id === where.id),
      create: async ({ data }: any) => ({ ...data, id: 1 }),
    },
    comment: { findMany: async ({ where }: any) => history.filter((row) => !where.createdAt?.lt || !row.createdAt || row.createdAt < where.createdAt.lt) },
    taskSectionEvent: { create: async () => ({}) },
    agent: { findUnique: async () => ({ id: "managed", userId: 123, displayName: "Agent" }) },
    invite: {
      findFirst: async ({ where }: any) => invites.find((invite) => matches(invite, where)),
      findMany: async () => invites,
      create: async ({ data }: any) => { const invite = { ...data, id: `invite-${invites.length + 1}`, invitedBy: users.get(data.userId), project: projects.get(data.projectId) }; invites.push(invite); return invite; },
      update: async () => ({}),
      updateMany: async ({ where, data }: any) => {
        const rows = invites.filter((invite) => matches(invite, where));
        for (const invite of rows) {
          for (const [key, value] of Object.entries(data) as [string, any][]) {
            if (value && typeof value === "object" && "decrement" in value) invite[key] = (invite[key] ?? 0) - value.decrement;
            else if (value && typeof value === "object" && "push" in value) invite[key] = [...(invite[key] ?? []), value.push];
            else invite[key] = value;
          }
        }
        return { count: rows.length };
      },
    },
    member: {
      count: async ({ where }: any) => members.filter((member) => member.projectId === where.projectId && member.agentId == null && member.userId !== where.userId?.not).length,
      findUnique: async ({ where }: any) => members.find((member) => member.id === where.id),
      findFirst: async ({ where }: any) => members.find((member) => matches(member, where)),
      create: async ({ data }: any) => { const member = { id: members.length + 1, role: "Member", acceptedAt: null, agentId: null, ...data, user: users.get(data.userId) }; members.push(member); return member; },
      deleteMany: async () => ({}), updateMany: async () => ({}),
    },
    team: { findFirst: async () => ({ id: "team", googleAccount: { userId: 123 }, members: [] }), findUnique: async () => ({ googleAccount: { userId: 123 } }), updateMany: async () => ({}) },
    member_Team: { findFirst: async () => ({ status: "Accepted" }), findUnique: async () => ({ status: "Accepted" }), updateMany: async () => ({}) },
    assignees: { updateMany: async () => ({}) },
    notification: { updateMany: async () => ({}) },
    $executeRaw: async () => 0,
  };
  const intentMatches = (row: any, where: any): boolean => Object.entries(where).every(([key, value]: [string, any]) => {
    if (value instanceof Date) return row[key]?.getTime() === value.getTime();
    if (value && typeof value === "object") {
      if ("lte" in value) return row[key] !== null && row[key] <= value.lte;
      if ("lt" in value) return row[key] !== null && row[key] < value.lt;
    }
    return row[key] === value;
  });
  prisma.analyticsIntent = {
    createMany: async ({ data, skipDuplicates }: any) => {
      if (!skipDuplicates) throw Error("intent insert must not abort on duplicates");
      let count = 0;
      for (const input of data) {
        if (intentRows.some((row) => row.key === input.key)) continue;
        intentRows.push({ id: `intent-${intentRows.length + 1}`, attempts: 0, nextAttemptAt: new Date(), processedAt: null,
          lastError: null, createdAt: new Date(), ...input, payload: JSON.parse(JSON.stringify(input.payload)) });
        count++;
      }
      return { count };
    },
    findUniqueOrThrow: async ({ where }: any) => {
      const row = intentRows.find((row) => intentMatches(row, where));
      if (!row) throw Error("intent not found");
      return { ...row };
    },
    findMany: async ({ where, take, orderBy }: any) => intentRows.filter((row) => intentMatches(row, where))
      .sort((a, b) => a[Object.keys(orderBy)[0]] - b[Object.keys(orderBy)[0]]).slice(0, take).map((row) => ({ ...row })),
    updateMany: async ({ where, data }: any) => {
      const rows = intentRows.filter((row) => intentMatches(row, where));
      for (const row of rows) for (const [key, value] of Object.entries(data) as [string, any][]) {
        row[key] = value && typeof value === "object" && "increment" in value ? row[key] + value.increment : value;
      }
      return { count: rows.length };
    },
    deleteMany: async ({ where }: any) => {
      const rows = intentRows.filter((row) => !intentMatches(row, where));
      const count = intentRows.length - rows.length;
      intentRows.splice(0, intentRows.length, ...rows);
      return { count };
    },
  };
  prisma.user.update = async () => ({});
  let transactionTail = Promise.resolve();
  prisma.$transaction = (callback: any) => {
    const transaction = transactionTail.then(() => callback(prisma));
    transactionTail = transaction.catch(() => undefined);
    return transaction;
  };
  const prismaCalls: string[] = [];
  for (const [model, methods] of Object.entries(prisma)) {
    if (typeof methods === "function") {
      prisma[model] = (...args: any[]) => { prismaCalls.push(model); return methods(...args); };
    } else {
      const functions = methods as Record<string, any>;
      for (const [method, implementation] of Object.entries(functions)) {
        functions[method] = (...args: any[]) => { prismaCalls.push(`${model}.${method}`); return implementation(...args); };
      }
    }
  }
  const flagChecks: { key: string; userId: number }[] = [];
  const noop = async () => undefined;
  const mocks: Record<string, any> = {
    "@/lib/auth/agentScope": nativeRequire("./agent-board-scope.cjs").enforcedScope,
    "server-only": {},
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/agents/selfJoin": { allowAgentSelfJoin: async () => ({ ok: false, projectId: 0 }) },
    "@/lib/flags": { FEATURE_FLAG_QA_USER_ID: 985, FEATURE_FLAG_OWNER_USER_ID: 6, HTPR_7292_SHARED_ACCOUNT_CATEGORY_FLAG: "htpr-7292-shared-account-category", HTPR_10125_ATOMIC_BOARD_JOIN_FLAG: "htpr-10125-atomic-board-join", isFeatureEnabled: async (key: string, userId: number) => { flagChecks.push({ key, userId }); return enabled && !disabledFlags.has(key); } },
    "@vercel/functions": { waitUntil: (promise: Promise<unknown>) => { jobs.push(promise); if (failure === "schedule") throw Error("mock schedule unavailable"); } },
    "posthog-node": { PostHog: class {
      constructor() { if (failure === "constructor") throw Error("mock client unavailable"); }
      captureImmediate = async (capture: any) => {
        captureAttempts.push(capture);
        prismaCalls.push("captureImmediate");
        if (failure === "capture") throw Error("mock capture unavailable");
        const { uuid, ...payload } = capture;
        captures.push(payload);
      };
    } },
    "@/utils/controllers/logs/createLog": { default: noop },
    "@/utils/controllers/logs/quietPersonalLog": nativeRequire("./stub-map.cjs").quietPersonalLogStub(),
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value: any) => value, suggestProjectPrefix: () => "BOARD" },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { buildDefaultTitle: () => "Board", getViewFromProject: () => undefined },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": { defaultFilterSettings: {} },
    "@/utils/controllers/projects/boardQuota": { isBoardLimitReached: async () => false },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: async () => true },
    "@/lib/demo/guestGuard": { isGuestRequest: async () => false },
    "@/lib/auth/unverifiedEmailAccount": { unverifiedEmailAccount: async () => "allowed", accountNotificationsBlocked: async () => false },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 123 }) },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [123] },
    "@/lib/auth/session": { verifySession: () => ({ id: 50 }) },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/subscription": {},
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 77 } },
    "@/lib/stripeCustomerName": {},
    "@/lib/onboarding/installCommands": { CLI_INSTALL_COMMAND: "mock-install-command", CLI_LOGIN_COMMAND: "hypertask login", CLI_WINDOWS_NOTE: "mock-windows-note" },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "BOARD" },
    "@/utils/controllers/projects/createProjectWithStableName": { createProjectWithStableName: async (data: any) => prisma.project.create({ data }), createProvisionedProjectWithStableName: async (data: any) => prisma.project.create({ data }) },
    "@/utils/controllers/tasks/createTaskCore": { createTaskCore: async () => ({ task: { id: 8 } }), createProvisionedTaskCore: async () => ({ task: { id: 8 } }) },
    "@/lib/mcp/boards/createBoardFromManifest": { createBoardFromManifest: async () => { throw new Error("manifest path not expected"); } },
    "@/utils/controllers/assignees/assign": { default: noop },
    "@/pages/api/invite/createInviteLink": { createNotification: noop, generateInviteLink: (id: string) => `http://localhost/invite?key=${id}`, setViewSlug: () => undefined },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: noop },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: async (_id: any, callback: any) => callback(() => {}) },
    "@/lib/teamMembership": { ensureTeamMembership: async () => ({ created: false, member: { status: "Accepted", user: {} } }) },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: async (_teamId: string, mutate: any) => { const mutation = await mutate(() => {}); return { value: mutation?.value, billing: "OK" }; } },
    "@/utils/controllers/members/updateTrial": { updateTrial: noop },
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 402, body: {} }), assertBoardRoom: async () => {}, assertTaskCountTransition: async () => {} },
    "@/lib/tickets/plainLanguageTicket.mjs": { PlainLanguageTicketError: class PlainLanguageTicketError extends Error {}, hasPlainLanguageTicketBlock: () => true, assertPlainLanguageTicketBlock: () => {}, isInternalAgentTicketBoard: () => false, plainLanguageTicketRefusalMessage: () => "" },
  };
  const cache = new Map<string, any>();
  function load(file: string, source?: string): any {
    const absolute = path.resolve(root, file);
    if (cache.has(absolute)) return cache.get(absolute).exports;
    const loaded = { exports: {} as any };
    cache.set(absolute, loaded);
    const compiled = ts.transpileModule(source ?? fs.readFileSync(absolute, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    const requireMock = (name: string) => {
      let key = name;
      if (name.startsWith(".")) key = "@/" + path.relative(path.join(root, "src"), path.resolve(path.dirname(absolute), name)).replace(/\.ts$/, "");
      if (key in mocks) {
        const mocked = mocks[key];
        const descriptor = mocked && typeof mocked === "object" ? Object.getOwnPropertyDescriptor(mocked, "__esModule") : undefined;
        if (mocked && typeof mocked === "object" && (!descriptor || descriptor.writable || descriptor.set)) mocked.__esModule = true;
        return mocked;
      }
      if (key.startsWith("@/")) {
        if (key === "@/utils/controllers/tasks/singleTaskHelpers") return load("src/utils/controllers/tasks/singleTaskHelpers.ts");
        if (key === "@/utils/controllers/tasks/singleTaskFieldHelpers") return load("src/utils/controllers/tasks/singleTaskFieldHelpers.ts");
        const allowed = ["@/lib/identity", "@/lib/api/refusal", "@/lib/mcp/fieldError", "@/lib/api/contracts/sectionWrites", "@/lib/flags/approvalWords", "@/lib/auth/crossTeamContext", "@/lib/mcp/agents/delegatedAccess", "@/lib/mcp/agents/scopes", "@/lib/flags/definitions/", "@/lib/funnelProbe/", "@/lib/analytics/", "@/lib/telemetry/", "@/lib/demo/guest", "@/lib/mcp/clientTelemetry", "@/lib/mcp/oauthTokenContract", "@/lib/mcp/boards/columnRole", "@/lib/mcp/tasks/humanMutationOverride", "@/lib/logging/", "@/lib/text/safeHtmlText.mjs"];
        if (!allowed.some((prefix) => key.startsWith(prefix))) throw Error(`Unmocked dependency ${key}`);
        const relative = key.slice(2);
        return load(/\.(?:mjs|cjs|json)$/.test(relative) ? `src/${relative}` : `src/${relative}.ts`);
      }
      return nativeRequire(name);
    };
    vm.runInThisContext(`(function(require,module,exports){${compiled}\n})`, { filename: absolute })(requireMock, loaded, loaded.exports);
    return loaded.exports;
  }
  function scheduleCapture(work: () => Promise<unknown>) {
    jobs.push(Promise.resolve().then(work).catch(() => undefined));
  }
  const capture = {
    connection: (userId: number, token: string, transport: string, clientName: string | null = null, connectedAt = new Date(), connectionKey = "test-connection") => scheduleCapture(() => load("src/lib/telemetry/activationOccurrences.ts").captureAgentConnection({ userId, transport, clientName, connectedAt: connectedAt.toISOString(), fingerprint: createHash("sha256").update(token).digest("hex"), connectionKey })),
    activation: (...args: any[]) => scheduleCapture(() => load("src/lib/telemetry/activationOccurrences.ts").captureActivationOccurrence(...args)),
    completion: (before: any, after: any, agentId?: string | null) => {
      if (!agentId || after.status === "Deleted" || (before.sectionId === after.sectionId && before.section === after.section && before.status === after.status)) return;
      scheduleCapture(() => load("src/lib/telemetry/activationOccurrences.ts").captureAgentTaskCompletion({ before, after, completedAt: (after.updatedAt ?? new Date()).toISOString() }));
    },
    invite: (invite: any, method: string, inviterUserId = invite.userId) => scheduleCapture(() => load("src/lib/telemetry/inviteAnalytics.ts").captureInviteSent({ invite, method, inviterUserId, occurredAt: new Date().toISOString() })),
    member: (membershipId: number, userId: number, projectId: number, invitationId: string | null = null, inviterUserId: number | null = null) => scheduleCapture(() => load("src/lib/telemetry/inviteAnalytics.ts").captureMemberJoined({ membershipId, userId, projectId, invitationId, inviterUserId, occurredAt: new Date().toISOString() })),
  };
  async function connect(...args: any[]) {
    const key = await load("src/lib/telemetry/activationOccurrences.ts").enqueueAgentConnection(prisma, ...args);
    if (key) load("src/lib/telemetry/analyticsIntents.ts").processAnalyticsIntentSoon(key);
    return key;
  }
  async function authenticate(...args: any[]) {
    const key = await load("src/lib/telemetry/activationOccurrences.ts").enqueueAuthenticatedConnection(prisma, ...args);
    if (key) load("src/lib/telemetry/analyticsIntents.ts").processAnalyticsIntentSoon(key);
    return key;
  }
  async function drain() { for (let index = 0; index < jobs.length; index++) await jobs[index]; }
  const outbox = () => load("src/lib/telemetry/analyticsOutbox.ts");
  mocks["@/lib/telemetry/analyticsOutbox"] = {
    isAnalyticsOutboxEnabled: async () => false,
    isSignupIdentifyOutboxEnabled: (userId: number) => outbox().isSignupIdentifyOutboxEnabled(userId),
    deliverAnalyticsOutbox: (row: any) => outbox().deliverAnalyticsOutbox(row),
    retryAnalyticsOutbox: () => outbox().retryAnalyticsOutbox(),
  };
  return { capture, connect, authenticate, intentRows, captures, captureAttempts, logs, jobs, users, projects, sections, tasks, invites, members, history, prisma, prismaCalls, flagChecks, mocks, load, drain, setEnabled: (value: boolean) => { enabled = value; }, setFlagEnabled: (key: string, value: boolean) => { if (value) disabledFlags.delete(key); else disabledFlags.add(key); }, setFailure: (value: typeof failure) => { failure = value; } };
}
