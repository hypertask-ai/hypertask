const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const pagePath = path.join(root, "src/app/detail/[...slug]/page.tsx");
const previousReact = global.React;
global.React = require("react");

const Unavailable = () => null;

stubModule(test, "src/app/detail/[...slug]/TaskDetailComp.tsx", { default: () => null });
stubModule(test, "src/app/unauthorized/page.tsx", { default: Unavailable });
stubModule(test, "src/lib/auth/accountSwitchRedirect.ts", { switchToSiblingAccount: async () => {} });
stubModule(test, "src/utils/controllers/taskDetail/load.ts", {
  fetchCommentsForSlug: async () => [],
  fetchTaskDetail: async () => null,
  findTaskNumberAlias: async () => null,
  parseDetailSlug: () => ({ projectId: 15, uniqueIndex: 6562 }),
  parseProjectSlug: () => 15,
});
stubModule(test, "src/lib/auth/serverUser.ts", {
  requireServerCookieUser: async () => ({ id: 42 }),
});
stubModule(test, "src/lib/prisma.ts", { default: {} });
stubModule(test, "src/lib/flags.ts", {
  isFeatureEnabled: async () => false,
});
stubModule(test, "src/lib/contexts/TaskDetail/TaskProvider.tsx", {
  TasksProvider: ({ children }) => children,
});
stubModule(test, "src/lib/contexts/TaskDetail/FollowersProvider.tsx", {
  FollowersProvider: ({ children }) => children,
});
stubModule(test, "src/utils/controllers/users/fetch_preferences.ts", {
  fetchUserPreferenceController: async () => ({
    res: {
      commentsStacked: false,
      scrollSetting: "Bottom",
      shareReadReceipts: false,
    },
  }),
});
stubModule(test, "src/utils/controllers/tasks/markRead.ts", {
  getTaskReadStateLastReadAt: async () => null,
});
stubModule(test, "src/utils/controllers/comments/readReceipts.ts", {
  filterCommentReadReceipts: async (comments) => comments,
});
stubModule(test, "src/lib/agentRuns/service.ts", {
  listTaskAgentRunActivities: async () => [],
});
stubModule(test, "next/navigation", {
  redirect: () => {
    throw new Error("late redirect called");
  },
});

const jitiModule = require("jiti");
const jiti = jitiModule.createJiti
  ? jitiModule.createJiti(__filename, {
      interopDefault: true,
      jsx: true,
      alias: { "@": path.join(root, "src") },
    })
  : jitiModule(__filename, {
      interopDefault: true,
      jsx: true,
      alias: { "@": path.join(root, "src") },
    });
const Page = jiti(pagePath).default;

test.after(() => {
  if (previousReact === undefined) delete global.React;
  else global.React = previousReact;
});

test("a deleted task renders the unavailable page without a late redirect", async () => {
  const result = await Page({
    params: Promise.resolve({ slug: ["project-15", "6562"] }),
    searchParams: Promise.resolve({}),
  });

  assert.equal(result.type, Unavailable);
});
