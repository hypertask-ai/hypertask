const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadDescriptionService() {
  const calls = [];
  const transaction = {
    $executeRaw: async () => {},
    description: {
      findUnique: async () => null,
      upsert: async (args) => {
        calls.push(args);
        return args.create;
      },
    },
    docVersion: {
      count: async () => 0,
      create: async () => {},
    },
  };
  const prisma = {
    $transaction: async (run) => run(transaction),
  };

  const loaded = loadModule("src/utils/controllers/description/common-description-create.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: async () => {} },
  });
  return { upsertTaskDescription: loaded.default, calls };
}

test("the shared description save path preserves headings, lists, and bold text", async () => {
  const { upsertTaskDescription, calls } = loadDescriptionService();
  const content = "<h2>Problem Context</h2><p>Checkout is restricted.</p><ul><li><p><strong>Cart</strong> is restricted.</p></li></ul>";

  await upsertTaskDescription({
    taskId: 1705,
    creatorId: 7,
    actingUserId: 7,
    content,
  });

  assert.equal(calls[0].create.content, content);
});

test("the shared description save path wraps bare text in editor blocks", async () => {
  const { upsertTaskDescription, calls } = loadDescriptionService();

  await upsertTaskDescription({
    taskId: 1705,
    creatorId: 6,
    actingUserId: 6,
    content: "Problem context\n\nAdd to cart is also restricted.",
  });

  assert.equal(
    calls[0].create.content,
    "<p>Problem context</p><p>Add to cart is also restricted.</p>",
  );
});
