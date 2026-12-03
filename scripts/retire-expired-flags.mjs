import { createRequire } from "node:module";
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { removalWindowDays, selectDueFlags } from "../src/lib/flags/removalWindow.mjs";

process.env.FEATURE_FLAG_TYPESCRIPT_PATH ||= createRequire(import.meta.url).resolve("typescript");
const { forceFlagOn } = await import("../.github/scripts/feature-flag-gate.mjs");
const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");

function flagStatesUrl(env) {
  let agent = Boolean(env.AGENT_TOKEN);
  try { agent ||= Boolean(JSON.parse(Buffer.from(env.HYPERTASKS_JWT_TOKEN.split(".")[1], "base64url").toString("utf8"))?.agentId); } catch {}
  return `https://app.hypertask.ai/api/${agent ? "mcp" : "admin"}/flags`;
}

export async function retireExpiredFlags({ root = process.cwd(), argv = process.argv.slice(2), now = new Date(), releasedAtByKey, flagStates, env = process.env, fetchImpl = fetch } = {}) {
  const { values } = parseArgs({ args: argv, options: {
    count: { type: "string", default: "5" }, keys: { type: "string" }, "released-at": { type: "string" },
    "allow-manual-consumers": { type: "boolean" }, "flag-states": { type: "string" },
    "dry-run": { type: "boolean" }, "migration-name": { type: "string", default: "retire_expired_flags_batch" },
  } });
  const count = Number(values.count), requested = values.keys?.split(",");
  if (!Number.isInteger(count) || count < 1 || count > 25 || (requested &&
      (!requested.length || requested.length > 25 || new Set(requested).size !== requested.length)) ||
      !/^[a-z][a-z0-9_]*$/.test(values["migration-name"])) throw new Error("Use 1..25 unique keys, --count 1..25 and a lowercase migration name");
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  if (flagStates === undefined && values["flag-states"]) flagStates = JSON.parse(readFileSync(path.resolve(root, values["flag-states"]), "utf8"));
  else if (flagStates === undefined) {
    const token = env.AGENT_TOKEN || env.HYPERTASKS_JWT_TOKEN;
    if (!token) throw new Error("Provide --flag-states <admin-flags.json> or AGENT_TOKEN/HYPERTASKS_JWT_TOKEN to verify persisted FeatureFlag.keep state");
    const res = await fetchImpl(flagStatesUrl(env), { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Failed to load persisted feature flag state: ${res.status}`);
    flagStates = (await res.json()).flags;
  }
  flagStates = flagStates?.flags ?? flagStates;
  const persistedByKey = new Map(Array.isArray(flagStates) ? flagStates.map((entry) => [entry?.key, entry]) : Object.entries(flagStates ?? {}));
  const directory = "src/lib/flags/definitions/", modesPath = "e2e/smoke/production-flag-modes.json";
  const modes = JSON.parse(read(modesPath));
  if (releasedAtByKey === undefined && values["released-at"]) releasedAtByKey = JSON.parse(readFileSync(path.resolve(root, values["released-at"]), "utf8"));
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0").filter((file) => file && ![`${directory}index.generated.ts`, "src/lib/flags/keys.ts", "src/lib/flags.ts", modesPath, "config/test-duration-weights.json"].includes(file) &&
      !file.startsWith("docs/") && !/\.(md|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pdf|zip|gz|mp[34]|webm|snap)$/i.test(file));
  const sources = new Map([...new Set(files)].filter((file) => existsSync(path.join(root, file))).map((file) => [file, read(file)]).filter(([, source]) => !source.includes("\0")));
  const eligible = [];
  for (const name of readdirSync(path.join(root, directory)).sort()) {
    if (!name.endsWith(".ts") || name === "index.generated.ts") continue;
    let flag;
    try { flag = parseFlagFile(read(directory + name), directory + name); } catch { continue; }
    const { definition: d, identifier } = flag;
    const persisted = persistedByKey.get(d.key);
    if (!persisted || persisted.keep !== false || persisted.mode !== "EVERYONE" || modes.modes[d.key] !== "EVERYONE" || d.releaseRisk?.highRisk) continue;
    const modeFile = `e2e/smoke/flag-modes/${d.key}.json`;
    if (existsSync(path.join(root, modeFile)) && JSON.stringify(JSON.parse(read(modeFile))) !== '{"mode":"EVERYONE"}') continue;
    let releasedAt = releasedAtByKey !== undefined ? releasedAtByKey?.[d.key] ?? null : persisted.releasedAt;
    if (releasedAtByKey === undefined && persisted.releasedAt === undefined) {
      const promotions = [["-S", '"EVERYONE"', modeFile], ["-G", `"${d.key}"[[:space:]]*:[[:space:]]*"EVERYONE"`, modesPath]]
        .map(([pickaxe, pattern, file]) => Date.parse(execFileSync("git", ["log", "-1", "--format=%cI", pickaxe, pattern, "--", file], { cwd: root, encoding: "utf8" }).trim()))
        .filter(Number.isFinite);
      if (d.defaultMode === "EVERYONE") promotions.push(Date.parse(d.shippedOn));
      if (promotions.length) releasedAt = new Date(Math.max(...promotions)).toISOString();
    }
    if (!selectDueFlags([{ key: d.key, mode: modes.modes[d.key], keep: persisted.keep, kind: d.kind, highRisk: d.releaseRisk?.highRisk, releasedAt }], now).length) continue;
    const edits = new Map();
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const identRe = new RegExp(`(?<![A-Za-z0-9_$])${esc(identifier)}(?![A-Za-z0-9_$])`);
    const keyRe = new RegExp(`(?<![A-Za-z0-9_-])${esc(d.key)}(?![A-Za-z0-9_-])`);
    let clean = true;
    for (const [file, source] of sources) {
      if (file === flag.path || file === modeFile || (!keyRe.test(source) && !identRe.test(source))) continue;
      if (!file.startsWith("src/")) {
        if (!requested?.includes(d.key) || !values["allow-manual-consumers"]) clean = false;
        continue;
      }
      if (/^src\/prisma\/migrations\/[^/]+\/migration\.sql$/.test(file)) {
        if (identRe.test(source)) clean = false;
        continue;
      }
      const folded = forceFlagOn(file, source, identifier);
      if (folded == null || identRe.test(folded) || keyRe.test(folded)) clean = false;
      else if (folded !== source) edits.set(file, folded);
    }
    if (clean) eligible.push({ ...flag, edits, modeFile });
  }
  const selected = requested ? requested.map((key) => {
    const flag = eligible.find((flag) => flag.definition.key === key);
    if (!flag) throw new Error(`Flag is not safely eligible: ${key}; requires safe consumers and a ${removalWindowDays({ kind: "bugfix" })}/${removalWindowDays({})}-day release window`);
    return flag;
  }).sort((a, b) => a.definition.key < b.definition.key ? -1 : 1) : eligible.slice(0, count);
  const summary = { eligible: eligible.length, selected: selected.map((flag) => flag.definition.key) };
  if (values["dry-run"] || !selected.length) return summary;
  const writes = new Map();
  for (const flag of selected) for (const file of flag.edits.keys()) {
    const folded = forceFlagOn(file, writes.get(file) ?? sources.get(file), flag.identifier);
    if (folded == null) throw new Error(`Batch cannot fold ${file}`);
    writes.set(file, folded);
  }
  let runtime = writes.get("src/lib/flags.ts") ?? read("src/lib/flags.ts");
  if (!runtime.includes("export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n")) throw new Error("Missing retired flag registries");
  for (const key of summary.selected) {
    if (runtime.includes(`"${key}"`)) throw new Error(`Already retired: ${key}`);
    runtime = runtime.replace("export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n", `$&  "${key}",\n`);
    if (runtime.includes("const RETIRED_CLIENT_FEATURE_FLAGS = {\n")) {
      runtime = runtime.replace("const RETIRED_CLIENT_FEATURE_FLAGS = {\n", `$&  "${key}": true,\n`);
    }
  }
  writes.set("src/lib/flags.ts", runtime);
  for (const key of summary.selected) delete modes.modes[key];
  writes.set(modesPath, `${JSON.stringify(modes, null, 2)}\n`);
  const migration = `src/prisma/migrations/${now.toISOString().replace(/[-:T]/g, "").slice(0, 14)}_${values["migration-name"]}/migration.sql`;
  if (existsSync(path.join(root, path.dirname(migration)))) throw new Error(`Migration already exists: ${migration}`);
  const { generateFlagIndex } = await import("./generate-flag-index.mjs");
  for (const [file, source] of writes) writeFileSync(path.join(root, file), source);
  for (const flag of selected) {
    unlinkSync(path.join(root, flag.path));
    if (existsSync(path.join(root, flag.modeFile))) unlinkSync(path.join(root, flag.modeFile));
  }
  mkdirSync(path.join(root, path.dirname(migration)), { recursive: true });
  writeFileSync(path.join(root, migration), summary.selected.map((key) => `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`).join(""));
  generateFlagIndex(root);
  return summary;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(await retireExpiredFlags()));
