const { loadModule } = require("./helpers/loadModule.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const { Prisma } = require("@prisma/client");


function loadBoardController(prisma) {
  const cache = new Map();
  const stubs = {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/tasks/attachAgentStatus": { attachAgentStatus: async rows => rows },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: async (tasks) => tasks,
    },
    "@/utils/controllers/tasks/attachWaitingOnUsers": {
      attachWaitingOnUsers: async (tasks) => tasks,
    },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
  };
  return loadModule("src/utils/controllers/projects/getBoardTasks.ts", stubs, { cache }).default;
}

async function boardQuery() {
  let query;
  const getBoardTasks = loadBoardController({
    project: {
      findFirst: async (args) => {
        query = args;
        return { id: 15, project_view: { allViews: [{ id: "saved-view" }] } };
      },
    },
    task: { findMany: async () => [{ id: 101 }] },
  });
  const result = await getBoardTasks(15, 6, 6);
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.tasks, [{ id: 101 }]);
  assert.deepEqual(result.json.allViews, [{ id: "saved-view" }]);
  return query;
}

test("real board query excludes hidden project text and pointer eligibility and keeps every other project scalar", async () => {
  const query = await boardQuery();
  assert.ok(query.select, "board metadata must use an explicit projection");
  assert.equal(query.include, undefined);
  const project = Prisma.dmmf.datamodel.models.find((model) => model.name === "Project");
  for (const field of project.fields.filter((field) => field.kind !== "object")) {
    if (["description", "playbook", "firstTaskPointerTaskId", "firstTaskPointerSectionId", "firstRealTaskCreatedAt"].includes(field.name)) {
      assert.equal(query.select[field.name], undefined, `${field.name} must not load`);
    } else {
      assert.equal(query.select[field.name], true, `${field.name} must remain`);
    }
  }
  for (const relation of ["members", "owner", "_count", "section", "cycles", "project_view"]) {
    assert.ok(query.select[relation], `${relation} must remain`);
  }
  assert.deepEqual(query.select.section.where, { deleted: false });
  assert.deepEqual(query.select.members.where.OR[1], {
    agent: { OR: [{ userId: 6 }, { visibility: "TEAM" }] },
  });
  assert.deepEqual(query.select.project_view.include.user_project_views.where, { userId: 6 });
});

test("real board query trims unused team and billing columns without changing entitlement inputs", async () => {
  const query = await boardQuery();
  const team = query.select?.team?.select;
  assert.ok(team, "board team must use an explicit projection");
  for (const field of ["description", "survey", "aiProviderSettings"]) {
    assert.equal(team[field], undefined, `${field} must not load`);
  }
  for (const field of ["id", "title", "totalSeats", "googleAccountId", "stripe_customer_id", "activeSubscriptionPlanId", "compedUntil", "allowedEmailDomains"]) {
    assert.equal(team[field], true, `${field} must remain`);
  }
  assert.deepEqual(team.googleAccount, { select: { userId: true } });
  assert.deepEqual(team.team_activity, { select: { hasCompletedTrial: true } });
  assert.deepEqual(team.byokApiKeys.select, { provider: true, enabled: true, alwaysUse: true });
  assert.deepEqual(team.subscriptionPlan.select, {
    priceId: true,
    subscriptionId: true,
    subscriptionStatus: true,
  });
  assert.equal(team.subscriptionPlan.take, undefined);
  assert.equal(team.subscriptionPlan.where, undefined);
  assert.deepEqual(team.subscriptionPlan.orderBy, { subscriptionStaretdAt: "desc" });
  assert.deepEqual(query.select.ai_custom_instructions.select, {
    id: true,
    model_selected: true,
    source_selected: true,
    customInstruction: true,
  });
});
