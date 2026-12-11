import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { removalWindowDays } from "../src/lib/flags/removalWindow.mjs";
import { foldFlagOnExtended, mentions } from "../.github/scripts/fold-flag-on.mjs";

export { foldFlagOnExtended };

const require = createRequire(import.meta.url);
const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_DIRECTORIES = new Set(["node_modules", ".next", "dist", "coverage", "generated"]);
const DEFINITIONS = "src/lib/flags/definitions/";
const RETIRED_MARKER = "export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n";
const MODES_FILE = "e2e/smoke/production-flag-modes.json";
const DAY_MS = 86_400_000;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export function loadTypeScript() {
  if (process.env.FEATURE_FLAG_TYPESCRIPT_PATH) return require(path.resolve(process.env.FEATURE_FLAG_TYPESCRIPT_PATH));
  try { return require("typescript"); } catch { throw new Error("Set FEATURE_FLAG_TYPESCRIPT_PATH to a TypeScript package to fold flag consumers"); }
}

function codeFiles(root, top) {
  const found = [], stack = [path.join(root, top)];
  if (!existsSync(stack[0])) return found;
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory() && !SKIP_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) stack.push(full);
      else if (CODE_FILE.test(entry.name) && !entry.name.startsWith(".")) found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  return found;
}
function readDefinitions(root) {
  const definitions = new Map(), directory = path.join(root, DEFINITIONS);
  if (existsSync(directory)) for (const name of readdirSync(directory).sort()) {
    if (!name.endsWith(".ts") || name.includes(".generated.")) continue;
    const text = readFileSync(path.join(directory, name), "utf8");
    const identifier = /export const ([A-Za-z0-9_$]+)\s*=/.exec(text)?.[1];
    if (identifier) definitions.set(name.slice(0, -3), { identifier, highRisk: /\bhighRisk\s*:/.test(text) });
  }
  return definitions;
}
function dueEntries(flagStates, definitions, now, includeExistingRemovalTasks = false) {
  const rows = Array.isArray(flagStates) ? flagStates : Object.entries(flagStates ?? {}).map(([key, value]) => ({ key, ...value }));
  const releasedAt = (entry) => Date.parse(entry.releasedAt ?? entry.shippedOn ?? "");
  return rows.filter((entry) => entry && entry.mode === "EVERYONE" && !entry.keep &&
    (includeExistingRemovalTasks || !(typeof entry.removalTaskId === "number" && entry.removalTaskId > 0)) &&
    Number.isFinite(releasedAt(entry)) && now.getTime() - releasedAt(entry) >= removalWindowDays({ kind: entry.kind, highRisk: Boolean(entry.highRisk || definitions.get(entry.key)?.highRisk) }) * DAY_MS
  ).sort((left, right) => (releasedAt(left) - releasedAt(right)) || (left.key < right.key ? -1 : 1));
}
async function regenerateIndex(root) {
  try { (await import("./generate-flag-index.mjs")).generateFlagIndex(root); }
  catch (error) { console.error(`Skipped flag index regeneration: ${error.message}`); }
}

export async function bulkRetireFlags(options = {}) {
  const { root = process.cwd(), argv = process.argv.slice(2), env = process.env, now = new Date(), fetchImpl = fetch } = options;
  const { values } = parseArgs({ args: argv, options: {
    "flag-states": { type: "string" }, keys: { type: "string" }, count: { type: "string", default: "50" },
    "migration-name": { type: "string", default: "bulk_retire_expired_flags" }, "dry-run": { type: "boolean", default: false },
    "include-existing-removal-tasks": { type: "boolean", default: false },
  } });
  const count = Number(values.count), requested = values.keys?.split(",").filter(Boolean);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error("--count must be 1..100");
  if (!/^[a-z][a-z0-9_]*$/.test(values["migration-name"])) throw new Error("--migration-name must be a lowercase slug");
  if (requested && (!requested.length || new Set(requested).size !== requested.length)) throw new Error("--keys needs unique comma-separated keys");
  let flagStates = options.flagStates;
  if (flagStates === undefined && values["flag-states"]) flagStates = readJson(path.resolve(root, values["flag-states"]));
  else if (flagStates === undefined) {
    const token = env.AGENT_TOKEN || env.HYPERTASKS_JWT_TOKEN;
    if (!token) throw new Error("Provide --flag-states <json> or AGENT_TOKEN/HYPERTASKS_JWT_TOKEN");
    let agent = Boolean(env.AGENT_TOKEN);
    try { agent ||= Boolean(JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))?.agentId); } catch {}
    const response = await fetchImpl(`https://app.hypertask.ai/api/${agent ? "mcp" : "admin"}/flags`, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Failed to load live flags: ${response.status}`);
    flagStates = await response.json();
  }
  flagStates = flagStates?.flags ?? flagStates;
  const ts = loadTypeScript(), definitions = readDefinitions(root), due = dueEntries(flagStates, definitions, now, values["include-existing-removal-tasks"]);
  const sources = new Map([...codeFiles(root, "src"), ...codeFiles(root, "tests")].map((file) => [file, readFileSync(path.join(root, file), "utf8")]));
  const skippedByReason = {}, skip = (reason) => { skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1; };
  const consumers = (key, identifier) => [...sources.keys()].filter((file) => file.startsWith("src/") && file !== "src/lib/flags.ts" && !file.startsWith(DEFINITIONS) &&
    !file.startsWith("src/prisma/") && !file.startsWith("src/generated/") && (mentions(sources.get(file), identifier) || mentions(sources.get(file), key)));
  const foldable = [];
  for (const entry of due) {
    const identifier = definitions.get(entry.key)?.identifier;
    if (!identifier) { skip("no-definition"); continue; }
    const files = consumers(entry.key, identifier);
    if (files.some((file) => { const next = foldFlagOnExtended(file, sources.get(file), identifier, ts, entry.key); return next === null || mentions(next, entry.key); })) { skip("unsafe-pattern"); continue; }
    foldable.push({ ...entry, identifier, files });
  }
  const selected = requested ? foldable.filter((entry) => requested.includes(entry.key)) : foldable.slice(0, count);
  if (requested) for (const key of requested) if (!selected.some((entry) => entry.key === key)) skip("not-due");
  const writes = new Map(), applied = [];
  for (const entry of selected) {
    const pending = new Map();
    if (entry.files.some((file) => { const next = foldFlagOnExtended(file, writes.get(file) ?? sources.get(file), entry.identifier, ts, entry.key); pending.set(file, next); return next === null || mentions(next, entry.key); })) { skip("unsafe-pattern"); continue; }
    for (const [file, text] of pending) writes.set(file, text);
    applied.push(entry);
  }
  const keys = applied.map((entry) => entry.key);
  const affectedTests = [...sources].filter(([file, text]) => file.startsWith("tests/") && applied.some((entry) => mentions(text, entry.key) || mentions(text, entry.identifier))).map(([file]) => file);
  const summary = { totalDue: due.length, foldableCount: foldable.length, selected: keys, skippedByReason, affectedTests, flagOnlyTestFiles: affectedTests.filter((file) => /^tests\/[^/]+-flag\.test\.cjs$/.test(file)) };
  if (values["dry-run"] || !keys.length) { console.log(JSON.stringify(summary, null, 2)); return summary; }
  for (const [file, text] of writes) if (text !== sources.get(file)) writeFileSync(path.join(root, file), text);
  for (const key of keys) for (const file of [`${DEFINITIONS}${key}.ts`, `e2e/smoke/flag-modes/${key}.json`]) if (existsSync(path.join(root, file))) unlinkSync(path.join(root, file));
  const modesPath = path.join(root, MODES_FILE);
  if (existsSync(modesPath)) {
    const modes = readJson(modesPath);
    for (const key of keys) delete modes.modes?.[key];
    writeFileSync(modesPath, `${JSON.stringify(modes, null, 2)}\n`);
  }
  const flagsPath = path.join(root, "src/lib/flags.ts");
  if (existsSync(flagsPath)) {
    const source = readFileSync(flagsPath, "utf8"), added = keys.filter((key) => !source.includes(`"${key}"`)).map((key) => `  "${key}",\n`).join("");
    if (added && source.includes(RETIRED_MARKER)) writeFileSync(flagsPath, source.replace(RETIRED_MARKER, RETIRED_MARKER + added));
  }
  const migrations = path.join(root, "src/prisma/migrations");
  const directory = path.join(migrations, `${now.toISOString().replace(/[-:TZ]/g, "").slice(0, 14)}_${values["migration-name"]}`);
  if (existsSync(directory)) throw new Error(`Migration already exists: ${directory}`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "migration.sql"), `${keys.map((key) => `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';`).join("\n")}\n`);
  await regenerateIndex(root);
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  bulkRetireFlags().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
