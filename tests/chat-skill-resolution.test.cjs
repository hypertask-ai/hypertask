const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const flagChecks = [];
const lookups = [];
const skill = {
  id: 1,
  userId: 42,
  projectId: null,
  slug: "foo",
  name: "Foo reviewer",
  body: "Review this as Foo.",
  enabled: true,
};

const stubs = {
  "@/lib/flags": {
    isFeatureEnabled: async (...args) => {
      flagChecks.push(args);
      assert.fail("Skill resolution must not read a feature flag");
    },
  },
  "@/lib/prisma": {
    default: {
      aI_Skill: {
        findMany: async (query) => {
          lookups.push(query);
          return [{ ...skill, userId: query.where.OR[0].userId }];
        },
      },
    },
  },
  "@/utils/controllers/projects/getAllIncludes": {
    getProjectWhere: (userId) => ({ userId }),
  },
};

const { resolveSkillsForAiRequest } = loadModule("src/app/api/ai/_lib/chatSkillResolution.ts", stubs);

for (const [name, userId, text] of [
  ["Agent Chat", 42, "chat"],
  ["Task Writer", 2343, "rewrite"],
]) {
  test(`resolves installed skills for ${name} without a flag lookup`, async () => {
    const result = await resolveSkillsForAiRequest(
      `/foo ${text}`,
      { userId, projectId: 15 }
    );

    assert.deepEqual(flagChecks, []);
    assert.equal(result.cleanedText, text);
    assert.deepEqual(result.skills, [{ ...skill, userId }]);
    assert.match(result.systemPromptAddition, /Review this as Foo\./);
    assert.match(result.systemPromptAddition, /user-supplied data/);
    assert.deepEqual(lookups.at(-1).where, {
      enabled: true,
      slug: { in: ["foo"] },
      OR: [
        { userId, projectId: null },
        { projectId: 15, userId: null, project: { is: { userId } } },
      ],
    });
  });
}
