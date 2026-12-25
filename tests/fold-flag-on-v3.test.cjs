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
  const keys = ["htpr-8054-graphite-2"];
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
  present(current, ["enabled(layoutFlagKeys.restore)", "enabled(themeFlagKeys.system)"]);
  missing(current, ["roundedEnabled: enabled", "chipEventsFlag: enabled"]);
});

const HOOK_TERNARY = `import { useFlag } from "@/hooks/useFlag";
import { HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG } from "@/lib/flags/definitions/htpr-9819-board-link-auto-switch";
import { HTPR_7339_AGENT_PULSE_DOT_FLAG } from "@/lib/flags/definitions/htpr-7339-agent-pulse-dot";
export const Unauthorized = () => {
  const pathname = usePathname() ?? "";
  const ticketRoute = pathname.startsWith("/detail/");
  const autoSwitched = useFlag(ticketRoute ? HTPR_7339_AGENT_PULSE_DOT_FLAG : HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG) && (ticketRoute || pathname.startsWith("/project"));
  return autoSwitched;
};`;

const AWAITED_TERNARY = `import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7339_AGENT_PULSE_DOT_FLAG } from "@/lib/flags/definitions/htpr-7339-agent-pulse-dot";
import { HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG } from "@/lib/flags/definitions/htpr-9819-board-link-auto-switch";
export async function siblingAccountSwitch(target: { kind: string }, currentUserId: number) {
  const flag = target.kind === "board" ? HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG : HTPR_7339_AGENT_PULSE_DOT_FLAG;
  if (!(await isFeatureEnabled(flag, currentUserId))) return { action: "stay" };
  return { action: "switch" };
}`;

test("rule G folds useFlag over a conditional key without putting the hook behind a branch", async () => {
  const file = "src/app/unauthorized/page.tsx";
  const second = await fold(file, HOOK_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(second, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch"]);
  present(second, ["useFlag(HTPR_7339_AGENT_PULSE_DOT_FLAG)", "!ticketRoute"]);
  assert.doesNotMatch(second, /useFlag\([^)]*\?/);
  assert.match(second, /const autoSwitched = \(useFlag\(HTPR_7339_AGENT_PULSE_DOT_FLAG\) \|\| !ticketRoute\) &&/);
  const first = await fold(file, HOOK_TERNARY, "HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot");
  missing(first, ["HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot"]);
  assert.doesNotMatch(first, /useFlag\([^)]*\?/);
  assert.match(first, /const autoSwitched = \(useFlag\(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG\) \|\| ticketRoute\) &&/);
});

test("rule H folds a ternary flag const read by isFeatureEnabled and drops the declaration", async () => {
  const file = "src/lib/auth/ticketAccountSwitch.ts";
  const board = await fold(file, AWAITED_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(board, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch", "const flag ="]);
  present(board, ['(target.kind === "board") || await isFeatureEnabled(HTPR_7339_AGENT_PULSE_DOT_FLAG, currentUserId)']);
  const account = await fold(file, AWAITED_TERNARY, "HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot");
  missing(account, ["HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot", "const flag ="]);
  present(account, ["!(target.kind === \"board\") || await isFeatureEnabled(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG, currentUserId)"]);
});

const foldOff = async (file, source, symbol, key) => {
  codemod ??= await import(pathToFileURL(path.join(root, ".github/scripts/fold-flag-on.mjs")).href);
  const folded = await codemod.foldFlagOffExtended(file, source, symbol, typescript, key);
  assert.ok(folded, `off fold failed for ${key}`);
  return folded;
};

const OFF_PANEL = `import { useFlag } from "@/hooks/useFlag";
import { HTPR_9000_DEAD_FLAG } from "@/lib/flags/definitions/htpr-9000-dead";
import { NewPanel } from "@/components/NewPanel";
export function Panel({ items, extra }: { items: string[]; extra: boolean }) {
  const deadOn = useFlag(HTPR_9000_DEAD_FLAG);
  const label = deadOn ? "new" : "old";
  const inverse = !deadOn ? "legacy" : "fresh";
  const both = deadOn && extra;
  const either = deadOn || extra;
  const keep = !deadOn && extra;
  const always = !deadOn || extra;
  if (deadOn) {
    items.push("new");
  } else {
    items.push("old");
  }
  if (deadOn) items.push("only-new");
  if (!deadOn) {
    items.push("only-old");
  }
  return (
    <div>
      {deadOn && <NewPanel />}
      <button disabled={deadOn && extra}>go</button>
      <span>{label}{inverse}{String(both)}{String(either)}{String(keep)}{String(always)}</span>
    </div>
  );
}`;

const OFF_RETURNS = `import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9001_DEAD_FLAG } from "@/lib/flags/keys";
export async function load(userId: number) {
  if (await isFeatureEnabled(HTPR_9001_DEAD_FLAG, userId)) return "new";
  const legacy = await loadLegacy(userId);
  return legacy;
}
export async function guard(userId: number) {
  if (!(await isFeatureEnabled(HTPR_9001_DEAD_FLAG, userId))) return "blocked";
  return "open";
}
export async function either(userId: number, extra: boolean) {
  return (await isFeatureEnabled(HTPR_9001_DEAD_FLAG, userId)) || extra;
}`;

const OFF_READY = `import { useFlag, useFlagReady } from "@/hooks/useFlag";
import { HTPR_9002_DEAD_FLAG } from "@/lib/flags/keys";
export function View() {
  const ready = useFlagReady(HTPR_9002_DEAD_FLAG);
  const on = useFlag(HTPR_9002_DEAD_FLAG);
  if (!ready) return null;
  return on ? "new" : "old";
}`;

const CANDIDATES = `import { featureFlagCandidateUserIds } from "@/lib/flags";
import { HTPR_9003_DEAD_FLAG } from "@/lib/flags/keys";
export async function audience() {
  const everyone = (await featureFlagCandidateUserIds(HTPR_9003_DEAD_FLAG)) === null;
  return everyone;
}`;

test("off fold keeps the flag-off side of ifs, ternaries, logical operators and JSX guards", async () => {
  const folded = await foldOff("src/components/Panel.tsx", OFF_PANEL, "HTPR_9000_DEAD_FLAG", "htpr-9000-dead");
  missing(folded, ["HTPR_9000_DEAD_FLAG", "htpr-9000-dead", "useFlag", "deadOn", "NewPanel", '"new"', '"fresh"', '"only-new"']);
  present(folded, ['const label = "old";', 'const inverse = "legacy";', "const both = false;", "const either = extra;", "const keep = extra;",
    "const always = true;", '  items.push("old");\n', '  items.push("only-old");\n', "<button disabled={false}>go</button>", "<span>"]);
  assert.doesNotMatch(folded, /\n\s*\n\s*<button/);
  assert.equal(await foldOff("src/components/Panel.tsx", folded, "HTPR_9000_DEAD_FLAG", "htpr-9000-dead"), folded);
});

test("off fold removes flag-on returns and keeps flag-off returns", async () => {
  const folded = await foldOff("src/lib/load.ts", OFF_RETURNS, "HTPR_9001_DEAD_FLAG", "htpr-9001-dead");
  missing(folded, ["HTPR_9001_DEAD_FLAG", "isFeatureEnabled", '"new"', '"open"']);
  present(folded, ["const legacy = await loadLegacy(userId);", 'return "blocked";', "return extra;"]);
});

test("off fold treats ready and loaded hooks as loaded while the flag reads false", async () => {
  const folded = await foldOff("src/components/View.tsx", OFF_READY, "HTPR_9002_DEAD_FLAG", "htpr-9002-dead");
  missing(folded, ["HTPR_9002_DEAD_FLAG", "useFlag", "if (!ready)", '"new"']);
  present(folded, ['return "old";']);
});

test("candidate user ids fold to everyone when on and to nobody when off", async () => {
  const on = await fold("src/lib/audience.ts", CANDIDATES, "HTPR_9003_DEAD_FLAG", "htpr-9003-dead");
  present(on, ["const everyone = true;"]);
  const off = await foldOff("src/lib/audience.ts", CANDIDATES, "HTPR_9003_DEAD_FLAG", "htpr-9003-dead");
  missing(off, ["HTPR_9003_DEAD_FLAG", "featureFlagCandidateUserIds"]);
  present(off, ["const everyone = false;"]);
});

test("off fold of conditional flag keys keeps hooks unconditional and drops the ternary const", async () => {
  const file = "src/app/unauthorized/page.tsx";
  const second = await foldOff(file, HOOK_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(second, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch"]);
  assert.match(second, /const autoSwitched = \(useFlag\(HTPR_7339_AGENT_PULSE_DOT_FLAG\) && ticketRoute\) &&/);
  const first = await foldOff(file, HOOK_TERNARY, "HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot");
  missing(first, ["HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot"]);
  assert.match(first, /const autoSwitched = \(useFlag\(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG\) && !ticketRoute\) &&/);
  const auth = "src/lib/auth/ticketAccountSwitch.ts";
  const board = await foldOff(auth, AWAITED_TERNARY, "HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "htpr-9819-board-link-auto-switch");
  missing(board, ["HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG", "const flag ="]);
  present(board, ['!(target.kind === "board") && await isFeatureEnabled(HTPR_7339_AGENT_PULSE_DOT_FLAG, currentUserId)']);
  const account = await foldOff(auth, AWAITED_TERNARY, "HTPR_7339_AGENT_PULSE_DOT_FLAG", "htpr-7339-agent-pulse-dot");
  missing(account, ["HTPR_7339_AGENT_PULSE_DOT_FLAG", "const flag ="]);
  present(account, ['(target.kind === "board") && await isFeatureEnabled(HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG, currentUserId)']);
});

test("on and off folds of the same flag disagree", async () => {
  const on = await fold("src/components/Panel.tsx", OFF_PANEL, "HTPR_9000_DEAD_FLAG", "htpr-9000-dead");
  present(on, ['const label = "new";', "<NewPanel />"]);
  const off = await foldOff("src/components/Panel.tsx", OFF_PANEL, "HTPR_9000_DEAD_FLAG", "htpr-9000-dead");
  assert.notEqual(on, off);
});

const SPREAD_QUERY = `import { useFlag } from "@/hooks/useFlag";
import { HTPR_9003_DEDUPE_FLAG, HTPR_9004_BATCH_FLAG } from "@/lib/flags/keys";
export const useHyper = (initialData?: unknown) => {
  const dedupe = useFlag(HTPR_9003_DEDUPE_FLAG);
  const batch = useFlag(HTPR_9004_BATCH_FLAG);
  return useQuery({
    queryKey: ["hyper-ai"],
    ...(batch
      ? { ...(initialData ? { initialData } : {}), staleTime: Infinity, retry: false }
      : {
          initialData: initialData ?? [],
          ...(dedupe ? { initialData, staleTime: 60 * 60 * 1000 } : {}),
        }),
  });
};
`;

test("on fold flattens an object spread and drops the earlier duplicate key", async () => {
  const deduped = await fold("src/hooks/useHyper.ts", SPREAD_QUERY, "HTPR_9003_DEDUPE_FLAG", "htpr-9003-dedupe");
  missing(deduped, ["HTPR_9003_DEDUPE_FLAG", "dedupe", "initialData ?? []"]);
  present(deduped, ["      : {\n          initialData, staleTime: 60 * 60 * 1000,\n        }),\n"]);
  const batched = await fold("src/hooks/useHyper.ts", deduped, "HTPR_9004_BATCH_FLAG", "htpr-9004-batch");
  missing(batched, ["useFlag", "batch", "60 * 60"]);
  present(batched, ['    queryKey: ["hyper-ai"],\n    ...(initialData ? { initialData } : {}), staleTime: Infinity, retry: false,\n  });']);
});

for (const [name, literal, expected] of [
  ["a logical spread", "{ x, ...(on && { a }) }", "{ x, a }"],
  ["a key set again after the spread", "{ ...(on ? { a: 1, b: 2 } : {}), a: 3 }", "{ b: 2, a: 3 }"],
  ["an empty kept spread", "{ x, ...(on ? {} : { a }) }", "{ x }"],
  ["two folded spreads sharing a key", "{ ...(on ? { a: 1 } : {}), x, ...(on ? { a: 2 } : {}) }", "{ x, a: 2 }"],
  ["a duplicate whose value has side effects", "{ a: load(), ...(on ? { a: 1 } : {}) }", "{ a: load(), ...({ a: 1 }) }"],
  ["an unrelated conditional spread", "{ a: 1, ...(x ? { a: 2 } : {}), b: on ? 1 : 2 }", "{ a: 1, ...(x ? { a: 2 } : {}), b: 1 }"],
]) {
  test(`on fold of ${name} keeps the same object`, async () => {
    const source = `import { useFlag } from "@/hooks/useFlag";\nimport { HTPR_9005_SPREAD_FLAG } from "@/lib/flags/keys";\nexport function build(x, a) {\n  const on = useFlag(HTPR_9005_SPREAD_FLAG);\n  return ${literal};\n}\n`;
    assert.equal(await fold("src/hooks/build.ts", source, "HTPR_9005_SPREAD_FLAG", "htpr-9005-spread"), `export function build(x, a) {\n  return ${expected};\n}\n`);
  });
}

const inline = async (source, helper) => {
  codemod ??= await import(pathToFileURL(path.join(root, ".github/scripts/fold-flag-on.mjs")).href);
  return codemod.inlineFlagHelper("src/lib/reader.ts", source, "src/lib/themeFlags.ts", helper, (specifier) => specifier === "@/lib/themeFlags", typescript);
};
const THEME_HELPER = 'import { SYSTEM_FLAG } from "@/lib/flags/definitions/htpr-2-system";\nexport const themeFlagKeys = { system: SYSTEM_FLAG } as const;\n';

test("a flag-only helper inlines to its flag symbols and any other use is refused", async () => {
  const reader = (body) => `import { themeFlagKeys } from "@/lib/themeFlags";\n${body}\n`;
  assert.equal(await inline(reader("export const read = () => useFlag(themeFlagKeys.system);"), THEME_HELPER),
    'import { SYSTEM_FLAG } from "@/lib/themeFlags";\nexport const read = () => useFlag(SYSTEM_FLAG);\n');
  for (const body of ["export const all = Object.values(themeFlagKeys);", "export const one = themeFlagKeys[name];", "export const gone = themeFlagKeys.missing;"]) {
    assert.equal(await inline(reader(body), THEME_HELPER), null, body);
  }
  const source = reader("export const read = () => useFlag(themeFlagKeys.system);");
  assert.equal(await inline(source, `${THEME_HELPER}export function track() { return send(); }\n`), source);
});

const REAL_THEME_HELPER = `import { HTPR_8710_RESTORE_THEMES_FLAG } from "@/lib/flags/definitions/htpr-8710-restore-themes";
import { HTPR_8710_THEME_SYSTEM_FLAG } from "@/lib/flags/definitions/htpr-8710-theme-system";
import { HTPR_8710_THEME_PORCELAIN_FLAG } from "@/lib/flags/definitions/htpr-8710-theme-porcelain";
import { HTPR_8710_THEME_GRAPHITE_FLAG } from "@/lib/flags/definitions/htpr-8710-theme-graphite";
import { HTPR_8710_THEME_AMOLED_FLAG } from "@/lib/flags/definitions/htpr-8710-theme-amoled";
import { HTPR_8710_THEME_DIA_FLAG } from "@/lib/flags/definitions/htpr-8710-theme-dia";

export const themeFlagKeys = {
  system: HTPR_8710_THEME_SYSTEM_FLAG,
  porcelain: HTPR_8710_THEME_PORCELAIN_FLAG,
  graphite: HTPR_8710_THEME_GRAPHITE_FLAG,
  amoled: HTPR_8710_THEME_AMOLED_FLAG,
  dia: HTPR_8710_THEME_DIA_FLAG,
} as const;

export { HTPR_8710_RESTORE_THEMES_FLAG };
`;
const REAL_THEME_READERS = {
  "src/hooks/useThemeVisibility.ts": `import { useMemo } from "react";
import { useFlag, useFlagLoaded } from "@/hooks/useFlag";
import { HTPR_8710_RESTORE_THEMES_FLAG, themeFlagKeys } from "@/lib/themeFlags";

export function useThemeVisibility() {
  const restore = useFlag(HTPR_8710_RESTORE_THEMES_FLAG);
  const restoreLoaded = useFlagLoaded(HTPR_8710_RESTORE_THEMES_FLAG);
  const system = useFlag(themeFlagKeys.system);
  const porcelain = useFlag(themeFlagKeys.porcelain);
  const graphite = useFlag(themeFlagKeys.graphite);
  const amoled = useFlag(themeFlagKeys.amoled);
  const dia = useFlag(themeFlagKeys.dia);
  const systemLoaded = useFlagLoaded(themeFlagKeys.system);
  const porcelainLoaded = useFlagLoaded(themeFlagKeys.porcelain);
  const graphiteLoaded = useFlagLoaded(themeFlagKeys.graphite);
  const amoledLoaded = useFlagLoaded(themeFlagKeys.amoled);
  const diaLoaded = useFlagLoaded(themeFlagKeys.dia);
  const loaded = restoreLoaded && (!restore || (systemLoaded && porcelainLoaded && graphiteLoaded && amoledLoaded && diaLoaded));
  return useMemo(() => ({ restore, loaded, system, porcelain, graphite, amoled, dia }), [restore, loaded, system, porcelain, graphite, amoled, dia]);
}
`,
  "src/lib/themeVisibilityServer.ts": `import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_8710_RESTORE_THEMES_FLAG, themeFlagKeys } from "@/lib/themeFlags";

export async function readThemeVisibility(userId: number) {
  const restore = await isFeatureEnabled(HTPR_8710_RESTORE_THEMES_FLAG, userId);
  const [system, porcelain, graphite, amoled, dia] = restore
    ? await Promise.all([
        isFeatureEnabled(themeFlagKeys.system, userId),
        isFeatureEnabled(themeFlagKeys.porcelain, userId),
        isFeatureEnabled(themeFlagKeys.graphite, userId),
        isFeatureEnabled(themeFlagKeys.amoled, userId),
        isFeatureEnabled(themeFlagKeys.dia, userId),
      ])
    : [false, false, false, false, false];
  return { restore, loaded: true, system, porcelain, graphite, amoled, dia };
}
`,
};

for (const [file, source] of Object.entries(REAL_THEME_READERS)) {
  test(`${file} folds every theme flag through the shared helper`, async () => {
    let current = await inline(source, REAL_THEME_HELPER);
    for (const name of ["restore-themes", "theme-system", "theme-porcelain", "theme-graphite", "theme-amoled", "theme-dia"]) {
      const key = `htpr-8710-${name}`;
      current = await fold(file, current, `${key.replaceAll("-", "_").toUpperCase()}_FLAG`, key);
    }
    missing(current, ["HTPR_8710", "themeFlagKeys", "@/lib/themeFlags", "useFlag", "isFeatureEnabled", "false"]);
  });
}
