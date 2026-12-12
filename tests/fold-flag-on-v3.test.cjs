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

const DEAD = `import { useEffect, useRef } from "react";\nimport { useFlag } from "@/hooks/useFlag";\nimport { HTPR_9021_NO_EMPTY_CHATS_FLAG } from "@/lib/flags/definitions/htpr-9021-no-empty-chats";
export function useSession(taskId: number) {\n  const noEmptyChats = useFlag(HTPR_9021_NO_EMPTY_CHATS_FLAG);\n  const startingSessionForTaskRef = useRef<number | null>(null);
  const currentTaskIdRef = useRef<number | undefined>(taskId);\n  currentTaskIdRef.current = taskId;\n  useEffect(() => {
    if (noEmptyChats || startingSessionForTaskRef.current === taskId) return;\n    startingSessionForTaskRef.current = taskId;\n    const created = startNewSession(() => currentTaskIdRef.current === taskId);
    if (!created) startingSessionForTaskRef.current = null;\n  }, [taskId, noEmptyChats, startNewSession]);\n  return null;
}`;

const SHADOW = `import { useFlag } from "@/hooks/useFlag";\nimport { HTPR_8149_ARCHIVE_FOCUS_ORDER_FLAG } from "@/lib/flags/definitions/htpr-8149-archive-focus-order";
export function Board() {\n  const archiveFocusOrder = useFlag(HTPR_8149_ARCHIVE_FOCUS_ORDER_FLAG);\n  const latestRef = useRef({ archiveFocusOrder });
  const handler = useCallback(() => {\n    const { archiveFocusOrder } = latestRef.current;\n    return archiveFocusOrder ? "focus" : "plain";
  }, [archiveFocusOrder]);\n  return handler;\n}`;

const MAP = `import { HTPR_8145_PHONE_ZOOM_FLAG } from "@/lib/flags/definitions/htpr-8145-phone-zoom";\nimport { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
const layoutFlagKeys = {\n  phoneZoom: HTPR_8145_PHONE_ZOOM_FLAG,\n  graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,
};\nexport function resolve(values: Record<string, boolean>, isMobile: boolean) {\n  const enabled = (key: string) => values[key] === true;
  return {\n    phoneZoom: isMobile && enabled(layoutFlagKeys.phoneZoom),\n    graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),
  };\n}`;

const JEV = `import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9046_JEV_DUPLICATE_HINT_FLAG } from "@/lib/flags/definitions/htpr-9046-jev-duplicate-hint";
const JEV = {\n  flag: HTPR_9046_JEV_DUPLICATE_HINT_FLAG,\n  model: "duplicate",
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
  const file = "src/hooks/useSession.ts", folded = await fold(file, DEAD, "HTPR_9021_NO_EMPTY_CHATS_FLAG", "htpr-9021-no-empty-chats");
  missing(folded, ["HTPR_9021_NO_EMPTY_CHATS_FLAG", "useFlag", "useRef", "noEmptyChats", "startingSessionForTaskRef", "currentTaskIdRef", "startNewSession", "created"]);
  assert.match(folded, /useEffect\(\(\) => \{\n\s+return;\n\s+\}, \[\]\);/);
  present(folded, ["return null;"]);
  assert.equal(await fold(file, folded, "HTPR_9021_NO_EMPTY_CHATS_FLAG", "htpr-9021-no-empty-chats"), folded);
});
test("rule B keeps a flag hook const whose name is redeclared in a nested scope", async () => {
  const folded = await fold("src/components/Board.tsx", SHADOW, "HTPR_8149_ARCHIVE_FOCUS_ORDER_FLAG", "htpr-8149-archive-focus-order");
  missing(folded, ["HTPR_8149_ARCHIVE_FOCUS_ORDER_FLAG", "useFlag"]);
  present(folded, ["const archiveFocusOrder = true;", "const { archiveFocusOrder } = latestRef.current;", 'return archiveFocusOrder ? "focus" : "plain";', "}, [archiveFocusOrder]);"]);
});
test("rule C folds object-map flag properties read through enabled and isFeatureEnabled", async () => {
  const map = await fold("src/lib/layoutFlags.ts", MAP, "HTPR_8145_PHONE_ZOOM_FLAG", "htpr-8145-phone-zoom");
  missing(map, ["HTPR_8145_PHONE_ZOOM_FLAG", "phoneZoom: HTPR_8145"]);
  present(map, ["phoneZoom: isMobile,", "graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,", "graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),"]);
  const jev = await fold("src/app/status/route.ts", JEV, "HTPR_9046_JEV_DUPLICATE_HINT_FLAG", "htpr-9046-jev-duplicate-hint");
  missing(jev, ["HTPR_9046_JEV_DUPLICATE_HINT_FLAG", "isFeatureEnabled", "flag:"]);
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
  const keys = ["htpr-7530-keep-ai-chat-closed", "htpr-7560-flag-reader-subscribe", "htpr-7615-sidebar-first-paint", "htpr-7627-ticket-first-screen", "htpr-7650-ai-chat-open-switches", "htpr-7718-first-visit-flag-seed", "htpr-7978-ai-chip-events", "htpr-8088-manual-chat", "htpr-8145-phone-zoom"];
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
