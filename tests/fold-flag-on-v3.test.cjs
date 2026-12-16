process.env.FEATURE_FLAG_TYPESCRIPT_PATH ||= require.resolve("typescript");
const assert = require("node:assert/strict"), test = require("node:test"), fs = require("node:fs"), path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = path.join(__dirname, ".."), typescript = require(process.env.FEATURE_FLAG_TYPESCRIPT_PATH);
let codemod;

const fold = async (file, source, symbol, key) => {
  codemod ??= await import(pathToFileURL(path.join(root, ".github/scripts/fold-flag-on.mjs")).href);
  const folded = await codemod.foldFlagOnExtended(file, source, symbol, typescript, key);
  assert.ok(folded, `fold failed for ${key}`);
  return folded;
};
const missing = (output, gone) => gone.forEach((item) => assert.ok(!output.includes(item), item));
const present = (output, kept) => kept.forEach((item) => assert.ok(output.includes(item), item));

const DEAD = `import { useEffect, useRef } from "react";\nimport { useFlag } from "@/hooks/useFlag";\nimport { HTPR_8095_SAMPLE_FLAG } from "@/lib/flags/definitions/htpr-8095-sample-flag";
export function useSession(taskId: number) {\n  const sampleEnabled = useFlag(HTPR_8095_SAMPLE_FLAG);\n  const startingSessionForTaskRef = useRef<number | null>(null);
  const currentTaskIdRef = useRef<number | undefined>(taskId);\n  currentTaskIdRef.current = taskId;\n  useEffect(() => {
    if (sampleEnabled || startingSessionForTaskRef.current === taskId) return;\n    startingSessionForTaskRef.current = taskId;\n    const created = startNewSession(() => currentTaskIdRef.current === taskId);
    if (!created) startingSessionForTaskRef.current = null;\n  }, [taskId, sampleEnabled, startNewSession]);\n  return null;
}`;

const SHADOW = `import { useFlag } from "@/hooks/useFlag";\nimport { HTPR_9921_DEDUPE_API_STORMS_FLAG } from "@/lib/flags/definitions/htpr-9921-dedupe-api-storms";
export function Board() {\n  const archiveFocusOrder = useFlag(HTPR_9921_DEDUPE_API_STORMS_FLAG);\n  const latestRef = useRef({ archiveFocusOrder });
  const handler = useCallback(() => {\n    const { archiveFocusOrder } = latestRef.current;\n    return archiveFocusOrder ? "focus" : "plain";
  }, [archiveFocusOrder]);\n  return handler;\n}`;

const MAP = `import { HTPR_9922_DEFER_BOARD_WARMING_FLAG } from "@/lib/flags/definitions/htpr-9922-defer-board-warming";\nimport { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
const layoutFlagKeys = {\n  phoneZoom: HTPR_9922_DEFER_BOARD_WARMING_FLAG,\n  graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,
};\nexport function resolve(values: Record<string, boolean>, isMobile: boolean) {\n  const enabled = (key: string) => values[key] === true;
  return {\n    phoneZoom: isMobile && enabled(layoutFlagKeys.phoneZoom),\n    graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),
  };\n}`;

const JEV = `import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_8096_SAMPLE_FLAG } from "@/lib/flags/definitions/htpr-8096-sample-flag";
const JEV = {\n  flag: HTPR_8096_SAMPLE_FLAG,\n  model: "duplicate",
};\nexport async function readJev(userId: number) {\n  return { ...JEV, enabled: await isFeatureEnabled(JEV.flag, userId) };\n}`;

const PARAM = `import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_7092_DECISIONS_FLAG } from "@/lib/flags/keys";
export async function getDecisions(\n  userId: number,\n  isEnabled: (key: string, userId: number) => Promise<boolean> = isFeatureEnabled,
): Promise<number[]> {\n  if (!(await isEnabled(HTPR_7092_DECISIONS_FLAG, userId).catch(() => false))) return [];\n  return load(userId);\n}`;

const CHAIN = `export function cachingEnabled(context: { promptCachingEnabled?: Promise<boolean> }) {
  return context.promptCachingEnabled ??= import("@/lib/flags/definitions/htpr-7689-prompt-caching")\n    .then(({ HTPR_7689_PROMPT_CACHING_FLAG }) => import("@/lib/flags")
      .then(({ isFeatureEnabled }) => isFeatureEnabled(HTPR_7689_PROMPT_CACHING_FLAG, 7)))\n    .catch(() => false);\n}`;

const AWAITED = `import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_7324_PLAN_AI_CAPS_FLAG } from "@/lib/flags/definitions/htpr-7324-plan-ai-caps";
export async function planMode(teamId: string, teamOwner: (id: string) => Promise<{ userId: number }>) {\n  try {
    return await isFeatureEnabled(HTPR_7324_PLAN_AI_CAPS_FLAG, (await teamOwner(teamId)).userId)\n      ? "plan" : "legacy";
  } catch {\n    return "strict";\n  }\n}`;

test("rule A drops statements after a folded unconditional return and cleans unused imports, refs and deps", async () => {
  const file = "src/hooks/useSession.ts", folded = await fold(file, DEAD, "HTPR_8095_SAMPLE_FLAG", "htpr-8095-sample-flag");
  missing(folded, ["HTPR_8095_SAMPLE_FLAG", "useFlag", "useRef", "sampleEnabled", "startingSessionForTaskRef", "currentTaskIdRef", "startNewSession", "created"]);
  assert.match(folded, /useEffect\(\(\) => \{\n\s+return;\n\s+\}, \[\]\);/);
  present(folded, ["return null;"]);
  assert.equal(await fold(file, folded, "HTPR_8095_SAMPLE_FLAG", "htpr-8095-sample-flag"), folded);
});
test("rule B keeps a flag hook const whose name is redeclared in a nested scope", async () => {
  const folded = await fold("src/components/Board.tsx", SHADOW, "HTPR_9921_DEDUPE_API_STORMS_FLAG", "htpr-9921-dedupe-api-storms");
  missing(folded, ["HTPR_9921_DEDUPE_API_STORMS_FLAG", "useFlag"]);
  present(folded, ["const archiveFocusOrder = true;", "const { archiveFocusOrder } = latestRef.current;", 'return archiveFocusOrder ? "focus" : "plain";', "}, [archiveFocusOrder]);"]);
});
test("rule C folds object-map flag properties read through enabled and isFeatureEnabled", async () => {
  const map = await fold("src/lib/layoutFlags.ts", MAP, "HTPR_9922_DEFER_BOARD_WARMING_FLAG", "htpr-9922-defer-board-warming");
  missing(map, ["HTPR_9922_DEFER_BOARD_WARMING_FLAG", "phoneZoom: HTPR_9922"]);
  present(map, ["phoneZoom: isMobile,", "graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,", "graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),"]);
  const jev = await fold("src/app/status/route.ts", JEV, "HTPR_8096_SAMPLE_FLAG", "htpr-8096-sample-flag");
  missing(jev, ["HTPR_8096_SAMPLE_FLAG", "isFeatureEnabled", "flag:"]);
  present(jev, ['model: "duplicate",', "{ ...JEV, enabled: true }"]);
});
test("rule D folds reads through a parameter defaulted to isFeatureEnabled and keeps the signature", async () => {
  const folded = await fold("src/utils/decisions.ts", PARAM, "HTPR_7092_DECISIONS_FLAG", "htpr-7092-decisions");
  missing(folded, ["HTPR_7092_DECISIONS_FLAG", "if (!("]);
  present(folded, ['import { isFeatureEnabled } from "@/lib/flags";', "isEnabled: (key: string, userId: number) => Promise<boolean> = isFeatureEnabled,", "return load(userId);"]);
});
test("rule E folds a chained dynamic flag loader to a settled promise", async () => {
  const folded = await fold("src/app/modelUsage.ts", CHAIN, "HTPR_7689_PROMPT_CACHING_FLAG", "htpr-7689-prompt-caching");
  missing(folded, ["HTPR_7689_PROMPT_CACHING_FLAG", "import(", "isFeatureEnabled"]);
  present(folded, ["context.promptCachingEnabled ??= Promise.resolve(true);"]);
});
test("rule F keeps the awaited argument of a folded conditional return", async () => {
  const folded = await fold("src/app/plan.ts", AWAITED, "HTPR_7324_PLAN_AI_CAPS_FLAG", "htpr-7324-plan-ai-caps");
  missing(folded, ["HTPR_7324_PLAN_AI_CAPS_FLAG", "isFeatureEnabled", "legacy"]);
  present(folded, ['await teamOwner(teamId);\n    return "plan";', '} catch {\n    return "strict";']);
});
test("folds every layout flag still declared in the real layoutFlags module", async (t) => {
  const file = "src/lib/firstScreen/layoutFlags.ts", absolute = path.join(root, file), retired = [];
  if (!fs.existsSync(absolute)) return t.skip("module removed");
  const keys = ["htpr-7978-ai-chip-events"];
  let current = fs.readFileSync(absolute, "utf8");
  for (const key of keys) {
    const definition = path.join(root, `src/lib/flags/definitions/${key}.ts`);
    if (!current.includes(key) || !fs.existsSync(definition)) continue;
    const symbol = fs.readFileSync(definition, "utf8").match(/export const ([A-Z0-9_]+) = /)[1];
    const next = await fold(file, current, symbol, key);
    assert.ok(next !== current, key);
    missing(next, [symbol]);
    current = next, retired.push(key);
  }
  if (!retired.length) return t.skip("every layout flag is retired");
  retired.forEach((key) => assert.ok(!current.includes(key), key));
  present(current, ["enabled(layoutFlagKeys.roundedEnabled)"]);
});

const HOOK_TERNARY = `import { useFlag } from "@/hooks/useFlag";
import { HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG } from "@/lib/flags/definitions/htpr-9819-board-link-auto-switch";
import { HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG } from "@/lib/flags/definitions/htpr-9621-auto-switch-account";
export const Unauthorized = () => {
  const pathname = usePathname() ?? "";
  const ticketRoute = pathname.startsWith("/detail/");
  const autoSwitched = useFlag(ticketRoute ? HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG : HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG) && (ticketRoute || pathname.startsWith("/project"));
  return autoSwitched;
};`;

const AWAITED_TERNARY = `import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG } from "@/lib/flags/definitions/htpr-9621-auto-switch-account";
import { HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG } from "@/lib/flags/definitions/htpr-9819-board-link-auto-switch";
export async function siblingAccountSwitch(target: { kind: string }, currentUserId: number) {
  const flag = target.kind === "board" ? HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG : HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG;
  if (!(await isFeatureEnabled(flag, currentUserId))) return { action: "stay" };
  return { action: "switch" };
}`;

test("rule G folds useFlag over a conditional key without putting the hook behind a branch", async () => {
  const file = "src/app/unauthorized/page.tsx";
  const second = await fold(file, HOOK_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(second, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch"]);
  present(second, ["useFlag(HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG)", "!ticketRoute"]);
  assert.doesNotMatch(second, /useFlag\([^)]*\?/);
  assert.match(second, /const autoSwitched = \(useFlag\(HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG\) \|\| !ticketRoute\) &&/);
  const first = await fold(file, HOOK_TERNARY, "HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG", "htpr-9621-auto-switch-account");
  missing(first, ["HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG", "htpr-9621-auto-switch-account"]);
  assert.doesNotMatch(first, /useFlag\([^)]*\?/);
  assert.match(first, /const autoSwitched = \(useFlag\(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG\) \|\| ticketRoute\) &&/);
});

test("rule H folds a ternary flag const read by isFeatureEnabled and drops the declaration", async () => {
  const file = "src/lib/auth/ticketAccountSwitch.ts";
  const board = await fold(file, AWAITED_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(board, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch", "const flag ="]);
  present(board, ['(target.kind === "board") || await isFeatureEnabled(HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG, currentUserId)']);
  const account = await fold(file, AWAITED_TERNARY, "HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG", "htpr-9621-auto-switch-account");
  missing(account, ["HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG", "htpr-9621-auto-switch-account", "const flag ="]);
  present(account, ["!(target.kind === \"board\") || await isFeatureEnabled(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG, currentUserId)"]);
});
