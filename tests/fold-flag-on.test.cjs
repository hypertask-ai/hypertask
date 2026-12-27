process.env.FEATURE_FLAG_TYPESCRIPT_PATH ||= require.resolve("typescript");
const assert = require("node:assert/strict"), test = require("node:test"), path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = path.join(__dirname, ".."), typescript = require(process.env.FEATURE_FLAG_TYPESCRIPT_PATH);
let codemod;

const foldOff = async (file, source, symbol, key) => {
  codemod ??= await import(pathToFileURL(path.join(root, ".github/scripts/fold-flag-on.mjs")).href);
  return codemod.foldFlagOffExtended(file, source, symbol, typescript, key);
};

const NESTED_HELPER = `import { useEffect, useRef, useState } from "react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9001_DEAD_HELPER_FLAG } from "@/lib/flags/definitions/htpr-9001-dead-helper";

const DeadHelper = ({ id }: { id: string }) => {
  const enabled = useFlag(HTPR_9001_DEAD_HELPER_FLAG);
  const [busy, setBusy] = useState(false);
  const processing = useRef(false);
  useEffect(() => {
    processing.current = enabled;
  }, [enabled, busy]);
  if (!enabled) return null;
  return <span>{id}{busy ? "busy" : "idle"}</span>;
};

export function Panel({ ids }: { ids: string[] }) {
  const offers = useFlag(HTPR_9001_DEAD_HELPER_FLAG);
  return <div>{offers && ids.map((id) => <DeadHelper key={id} id={id} />)}</div>;
}
`;

const ARROW_OBJECT = `import { useFlag } from "@/hooks/useFlag";
import { HTPR_9002_PANEL_FLAG } from "@/lib/flags/definitions/htpr-9002-panel";
export function Panel({ ids }: { ids: string[] }) {
  const flag = useFlag(HTPR_9002_PANEL_FLAG);
  const cards = useMemo(() => !flag ? { html: "x", ids: [] } : ids.map((id) => id), [flag]);
  return <div>{cards.ids.length}</div>;
}
`;

test("folding off drops a dead helper whose cleanup edits sit inside its deletion span", async () => {
  const folded = await foldOff("src/components/Panel.tsx", NESTED_HELPER, "HTPR_9001_DEAD_HELPER_FLAG", "htpr-9001-dead-helper");
  assert.ok(folded, "off fold failed for htpr-9001-dead-helper");
  ["DeadHelper", "HTPR_9001_DEAD_HELPER_FLAG", "useFlag", "useState", "useEffect", "useRef"].forEach((item) => assert.ok(!folded.includes(item), item));
  assert.match(folded, /export function Panel\(\{ ids \}: \{ ids: string\[\] \}\) \{\n\s+return <div><\/div>;\n\}/);
});

test("folding off keeps parentheses when an arrow body becomes an object literal", async () => {
  const folded = await foldOff("src/components/Panel.tsx", ARROW_OBJECT, "HTPR_9002_PANEL_FLAG", "htpr-9002-panel");
  assert.ok(folded, "off fold failed for htpr-9002-panel");
  assert.match(folded, /useMemo\(\(\) => \(\{ html: "x", ids: \[\] \}\), \[\]\)/);
});

const LAST_IN_LIST = `import "server-only";
import { featureFlagsForUser, RETIRED_FEATURE_FLAG_KEYS } from "@/lib/flags";
import { HTPR_9003_LAST_FLAG } from "@/lib/flags/definitions/htpr-9003-last";
import type { Seed } from "./contract";

const layoutFlagKeys = {
  lastEnabled: HTPR_9003_LAST_FLAG,
};

export async function resolveLayoutFlags(userId: number | null, candidates: readonly (Seed | null)[] = []) {
  const accountId = userId ?? -1;
  const seed = candidates.find(candidate => candidate?.accountId === accountId &&
    Object.values(layoutFlagKeys).every(key => typeof candidate.values[key] === "boolean"));
  const values = seed?.values ?? await featureFlagsForUser(accountId);
  const enabled = (key: string) => !RETIRED_FEATURE_FLAG_KEYS.has(key) && values[key] === true;

  return {
    signedIn: userId !== null,
    lastEnabled: enabled(layoutFlagKeys.lastEnabled),
  };
}
`;

test("folding off the last flag in a list removes the list and the flag read that served it", async () => {
  const folded = await foldOff("src/lib/layoutFlags.ts", LAST_IN_LIST, "HTPR_9003_LAST_FLAG", "htpr-9003-last");
  assert.equal(folded, `import "server-only";
import type { Seed } from "./contract";


export async function resolveLayoutFlags(userId: number | null, candidates: readonly (Seed | null)[] = []) {

  return {
    signedIn: userId !== null,
    lastEnabled: false,
  };
}
`);
});

test("folding off the last flag in a list refuses when live code still reads the list", async () => {
  const source = `${LAST_IN_LIST}export const flagNames = () => Object.keys(layoutFlagKeys);\n`;
  assert.equal(await foldOff("src/lib/layoutFlags.ts", source, "HTPR_9003_LAST_FLAG", "htpr-9003-last"), null);
});
