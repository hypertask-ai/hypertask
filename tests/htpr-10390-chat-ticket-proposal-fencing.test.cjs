const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};

function stub(relativePath, exports) {
  stubs[relativePath.replace(/^src\//, "@/").replace(/\.tsx?$/, "")] = exports;
}

function load(relativePath) {
  return loadModule(relativePath, stubs);
}

let proposalRow = null;
let nextTaskId = 9001;
let agentRole = "write";
let projectAccess = {
  project: { id: 15, title: "Product", uniqueIdentifier: "HTPR", teamId: "t1" },
  error: null,
};
let sectionAccess = {
  section: { id: 4309, section_title: "Bugs", projectId: 15 },
  error: null,
};
let updateManyCalls = [];
let archiveCalls = [];
let createTaskCalls = [];
let createTaskImpl = null;
let validateProjectAccessHook = null;

function baseProposal(overrides = {}) {
  return {
    id: "prop-1",
    status: "PENDING",
    outcome: "Rename the login button",
    ticketTitle: "Rename the login button",
    targetProjectId: 15,
    targetProjectTitle: "Product",
    targetSectionId: 4309,
    targetSectionTitle: "Bugs",
    failureMessage: null,
    taskId: null,
    confirmedAt: null,
    failedAt: null,
    dismissedAt: null,
    ...overrides,
  };
}

function matches(row, where = {}) {
  for (const [key, value] of Object.entries(where)) {
    if (key === "OR") {
      if (!value.some((branch) => matches(row, branch))) return false;
      continue;
    }
    if (key === "AND") {
      if (!value.every((branch) => matches(row, branch))) return false;
      continue;
    }
    const actual = row[key];
    if (value instanceof Date) {
      if (!(actual instanceof Date) || actual.getTime() !== value.getTime()) return false;
      continue;
    }
    if (value && typeof value === "object") {
      if ("in" in value && !value.in.includes(actual)) return false;
      if ("lt" in value && (!(actual instanceof Date) || !(actual < value.lt))) return false;
      continue;
    }
    if (actual !== value) return false;
  }
  return true;
}

function proposalView() {
  if (!proposalRow) return null;
  return {
    ...proposalRow,
    task: proposalRow.taskId
      ? {
          ticketNumber: `HTPR-${proposalRow.taskId}`,
          projectId: 15,
          uniqueIndex: proposalRow.taskId,
          status: "Normal",
        }
      : null,
  };
}

const prisma = {
  chatTicketProposal: {
    findFirst: async () => (proposalRow ? { ...proposalRow } : null),
    findUnique: async () => proposalView(),
    updateMany: async ({ where, data }) => {
      const selected = proposalRow && matches(proposalRow, where) ? [proposalRow] : [];
      for (const row of selected) Object.assign(row, data);
      updateManyCalls.push({ where, data, count: selected.length });
      return { count: selected.length };
    },
  },
  task: {
    update: async ({ where, data }) => {
      archiveCalls.push({ where, data });
      return { id: where.id, ...data };
    },
    delete: async () => {
      throw new Error("orphan tickets must be archived, not deleted");
    },
    deleteMany: async () => {
      throw new Error("orphan tickets must be archived, not deleted");
    },
  },
};

stub("src/lib/auth/agentScope.ts", require("./helpers/agent-board-scope.cjs").enforcedScope);
stub("src/lib/prisma.ts", { default: prisma });
stub("src/lib/auth/getSessionUser.ts", {
  getSessionUser: async () => ({ userId: 6 }),
});
stub("src/lib/agents/chatAccess.ts", {
  loadUserAgentChatSession: async () => ({
    ok: true,
    agentId: "agent-1",
    session: {
      id: "s1",
      agentId: "agent-1",
      userId: 6,
      agent: { id: "agent-1", displayName: "Dev 5" },
    },
  }),
  sidebarChatProjectId: () => undefined,
});
stub("src/lib/realtime/server.ts", {
  AGENT_CHAT_EVENT: "agent-chat:changed",
  broadcast: async () => null,
  userChannel: (userId) => `user-${userId}`,
});
stub("src/lib/mcp/agents/scopes.ts", {
  getAgentRole: async () => agentRole,
});
stub("src/lib/mcp/tasks/services.ts", {
  validateProjectAccess: async () => {
    if (validateProjectAccessHook) await validateProjectAccessHook();
    return projectAccess;
  },
  getSectionForTask: async () => sectionAccess,
});
stub("src/utils/controllers/projects/getAllIncludes.ts", {
  getProjectWhere: (userId, agentId, teamScope) => ({ userId, agentId, teamScope }),
});
stub("src/lib/planLimits.ts", {
  isPlanLimitReachedError: () => false,
  planLimitResponse: () => ({ status: 403, body: {} }),
});
stub("src/utils/controllers/tasks/createTaskCore.ts", {
  createTaskCore: async (options) => {
    createTaskCalls.push(options);
    if (createTaskImpl) return createTaskImpl(options);
    return {
      task: { id: nextTaskId, ticketNumber: `HTPR-${nextTaskId}` },
      description: null,
    };
  },
});

const confirmRoute = load(
  "src/app/api/agent-chat/[sessionId]/proposals/[proposalId]/route.ts",
);

function confirmPost(action = "confirm") {
  return confirmRoute.POST(
    new Request("https://app.hypertask.ai/api/agent-chat/s1/proposals/prop-1", {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
    { params: Promise.resolve({ sessionId: "s1", proposalId: "prop-1" }) },
  );
}

test.beforeEach(() => {
  proposalRow = baseProposal();
  nextTaskId = 9001;
  agentRole = "write";
  projectAccess = {
    project: { id: 15, title: "Product", uniqueIdentifier: "HTPR", teamId: "t1" },
    error: null,
  };
  sectionAccess = {
    section: { id: 4309, section_title: "Bugs", projectId: 15 },
    error: null,
  };
  updateManyCalls = [];
  archiveCalls = [];
  createTaskCalls = [];
  createTaskImpl = null;
  validateProjectAccessHook = null;
});

test("a stale confirm failure does not overwrite a newer active confirm lease", async () => {
  projectAccess = {
    project: null,
    error: { status: 403, message: "User does not have permission" },
  };
  let oldClaimTime = null;
  let newerClaimTime = null;
  validateProjectAccessHook = async () => {
    const claimCall = updateManyCalls.find(
      (call) => call.where.OR && call.data.status === "CONFIRMED",
    );
    oldClaimTime = claimCall.data.confirmedAt;
    newerClaimTime = new Date(oldClaimTime.getTime() + 30_000);
    proposalRow.status = "CONFIRMED";
    proposalRow.taskId = null;
    proposalRow.confirmedAt = newerClaimTime;
    proposalRow.failureMessage = null;
    proposalRow.failedAt = null;
  };

  const res = await confirmPost();
  assert.equal(res.status, 403);

  const failCall = updateManyCalls.find((call) => call.data.status === "FAILED");
  assert.ok(failCall);
  assert.equal(failCall.where.status, "CONFIRMED");
  assert.equal(failCall.where.taskId, null);
  assert.ok(failCall.where.confirmedAt instanceof Date);
  assert.equal(failCall.where.confirmedAt.getTime(), oldClaimTime.getTime());
  assert.equal(failCall.count, 0);
  assert.equal(proposalRow.status, "CONFIRMED");
  assert.equal(proposalRow.confirmedAt.getTime(), newerClaimTime.getTime());
  assert.equal(proposalRow.failureMessage, null);
  assert.equal(proposalRow.failedAt, null);
});

for (const nextState of ["DISMISSED", "FAILED"]) {
  test(`a concurrent ${nextState} during ticket creation archives the orphan ticket and returns 409`, async () => {
    const orphanId = nextTaskId;
    let releaseTask;
    let signalTaskStarted;
    const taskStarted = new Promise((resolve) => {
      signalTaskStarted = resolve;
    });
    const taskGate = new Promise((resolve) => {
      releaseTask = resolve;
    });
    createTaskImpl = async () => {
      signalTaskStarted();
      await taskGate;
      return {
        task: { id: orphanId, ticketNumber: `HTPR-${orphanId}` },
        description: null,
      };
    };

    const pending = confirmPost();
    await taskStarted;
    Object.assign(
      proposalRow,
      nextState === "DISMISSED"
        ? { status: "DISMISSED", dismissedAt: new Date() }
        : {
            status: "FAILED",
            failureMessage: "Stopped while creating the ticket",
            failedAt: new Date(),
          },
    );
    releaseTask();

    const res = await pending;
    assert.equal(res.status, 409);
    assert.equal(proposalRow.status, nextState);
    assert.equal(proposalRow.taskId, null);
    assert.equal(archiveCalls.length, 1);
    assert.equal(archiveCalls[0].where.id, orphanId);
    assert.equal(archiveCalls[0].data.status, "Archive");
    assert.ok(archiveCalls[0].data.archivedAt instanceof Date);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.proposal.status, nextState);
    assert.equal(body.proposal.task, null);
  });
}

test("a normal confirm claims a lease, then attaches the created ticket with the matching fence", async () => {
  const res = await confirmPost();
  assert.equal(res.status, 200);

  const claimCall = updateManyCalls.find(
    (call) => call.where.OR && call.data.status === "CONFIRMED",
  );
  assert.ok(claimCall);
  assert.ok(claimCall.data.confirmedAt instanceof Date);
  assert.equal(claimCall.count, 1);
  const claimTime = claimCall.data.confirmedAt;

  const attachCall = updateManyCalls.find((call) => call.data.taskId !== undefined);
  assert.ok(attachCall);
  assert.equal(attachCall.where.status, "CONFIRMED");
  assert.equal(attachCall.where.taskId, null);
  assert.ok(attachCall.where.confirmedAt instanceof Date);
  assert.equal(attachCall.where.confirmedAt.getTime(), claimTime.getTime());
  assert.equal(attachCall.count, 1);

  assert.equal(proposalRow.status, "CONFIRMED");
  assert.equal(proposalRow.taskId, nextTaskId);
  assert.equal(proposalRow.confirmedAt.getTime(), claimTime.getTime());
  assert.equal(archiveCalls.length, 0);
  assert.equal(createTaskCalls.length, 1);

  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.proposal.status, "CONFIRMED");
  assert.equal(body.proposal.task.ticketNumber, `HTPR-${nextTaskId}`);
});
