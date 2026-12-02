const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const plans = load("src/lib/subscriptionPlans.ts", {
  "@/lib/freePlanLimits": load("src/lib/freePlanLimits.ts"),
});
const limits = { planLimits: false, unlimitedTickets: false };

test("plan copy changes only the Pro allowance perk, never prices or limits", () => {
  const before = plans.subscriptionPlansFor(limits);
  const after = plans.subscriptionPlansFor(limits, true);
  const pro = after.find(plan => plan.id === "Pro");
  const perk = pro.perks.find(perk => perk.title === "LLM billing");
  assert.equal(perk.amount, "Included AI; add your own key for more");
  assert.doesNotMatch(perk.amount, /\$|overage|unlimited/i);
  assert.deepEqual(after.map(plan => plan.types), before.map(plan => plan.types));
  assert.deepEqual(after.filter(plan => plan.id !== "Pro"), before.filter(plan => plan.id !== "Pro"));
  assert.equal(before.find(plan => plan.id === "Pro").perks.find(perk => perk.title === "LLM billing").amount,
    "$15 of tokens / seat included (overage 1.2×)");
});

for (const corrected of [false, true]) {
  test(`trial table applies allowance copy with existing copy flag ${corrected}`, () => {
    const Screen = load("src/components/Modals/TrialPlan/TrialPlanComponents.tsx", {
      "@/components/Common/IconsGlobal": { IconsGlobal: { Check: () => null } },
      "@/lib/serverActions": {},
      "@/lib/subscriptionPlans": plans,
      "@/lib/flags/definitions/htpr-7686-free-plan-copy": { HTPR_7686_FREE_PLAN_COPY_FLAG: "copy" },
      "@/components/PageComponents/Kanban/HeaderComponents/StartPlanButton": {},
      "@/hooks/useFlag": { useFlag: name => name === "copy" && corrected, useFlagReady: () => true },
      "next/navigation": {},
    }).PlansTable;
    const html = renderToStaticMarkup(React.createElement(Screen));
    assert.doesNotMatch(html, /\$15|overage/);
    assert.match(html, /Included AI; add your own key for more/);
    assert.match(html, /Priority/);
    assert.match(html, /Your API keys/);
  });
}
