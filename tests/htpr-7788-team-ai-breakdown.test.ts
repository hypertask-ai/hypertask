import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { UserId } from "@/lib/ids";

process.env.DATABASE_URL = "postgresql://unused:unused@localhost:5432/unused";

const root = path.resolve(import.meta.dirname, "..");
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const gatewayUsage = () => import("@/app/api/settings/ai-usage/gatewayUsage");

test("the usage screen lists one card per owned team", () => {
  const section = read("src/components/Modals/Settings/AiUsageSection.tsx");

  assert.match(section, /\/api\/settings\/ai-usage\/owned-teams/);
  assert.match(section, /members\.length > 0/);
});

test("only the team owner reaches the team-wide list and member rows", () => {
  const list = read("src/app/api/settings/ai-usage/owned-teams/route.ts");
  const usage = read("src/app/api/settings/ai-usage/route.ts");

  assert.match(list, /googleAccount: \{ userId: user\.id \}/);
  assert.doesNotMatch(list, /members: \{ some/, "team members stay out");
  assert.match(usage, /isTeamOwner &&\s*\n\s*!customerFunded\s*\n\s*\? loadMemberSpendRows\(/);
  assert.match(usage, /buildGatewayMemberSpendRows\(/);
});

test("member spend rows reconcile to the team total", async () => {
  const { buildGatewayMemberSpendRows } = await gatewayUsage();
  const rows = buildGatewayMemberSpendRows(
    [
      { displayName: "Ada", userId: 1 as UserId },
      { displayName: "Bo", userId: 2 as UserId },
      { displayName: "Cy", userId: 3 as UserId },
    ],
    {
      results: [
        { tag: "user:1", total_cost: "3.5" },
        { tag: "user:2", total_cost: "1.25" },
        { tag: "included-with-hypertask", total_cost: "2" },
      ],
    },
    10,
  );

  assert.deepEqual(rows, [
    { label: "Ada", value: 3.5 },
    { label: "Bo", value: 1.25 },
    { label: "Cy", value: 0 },
    { label: "Other / agents", value: 5.25 },
  ]);
  assert.deepEqual(
    buildGatewayMemberSpendRows(
      [{ displayName: "Ada", userId: 1 as UserId }],
      { results: [{ tag: "user:1", total_cost: "12" }] },
      8,
    ),
    [{ label: "Ada", value: 12 }],
  );
});
