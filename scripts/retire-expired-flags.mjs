import { createRequire } from "node:module";
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

process.env.FEATURE_FLAG_TYPESCRIPT_PATH ||= createRequire(import.meta.url).resolve("typescript");
const { forceFlagOn } = await import("../.github/scripts/feature-flag-gate.mjs");
const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");

export async function retireExpiredFlags({ root = process.cwd(), argv = process.argv.slice(2), now = new Date() } = {}) {
  const { values } = parseArgs({ args: argv, options: {
    count: { type: "string", default: "5" }, keys: { type: "string" },
    "dry-run": { type: "boolean" }, "migration-name": { type: "string", default: "retire_expired_flags_batch" },
  } });
  const count = Number(values.count), requested = values.keys?.split(",");
  if (!Number.isInteger(count) || count < 1 || count > 5 || (requested &&
      (!requested.length || requested.length > 5 || new Set(requested).size !== requested.length)) ||
      !/^[a-z][a-z0-9_]*$/.test(values["migration-name"])) throw new Error("Use 1..5 unique keys, --count 1..5 and a lowercase migration name");
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const directory = "src/lib/flags/definitions/", modesPath = "e2e/smoke/production-flag-modes.json";
  const modes = JSON.parse(read(modesPath));
  const cutoff = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) - 14 * 86400000;
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "src", "tests"], { cwd: root, encoding: "utf8" })
    .split("\0").filter((file) => file && file !== `${directory}index.generated.ts` &&
      (!file.startsWith("tests/") || /\.[cm]?[jt]sx?$/.test(file)));
  const sources = new Map([...new Set(files)].filter((file) => existsSync(path.join(root, file))).map((file) => [file, read(file)]));
  const eligible = [];
  for (const name of readdirSync(path.join(root, directory)).sort()) {
    if (!name.endsWith(".ts") || name === "index.generated.ts") continue;
    let flag;
    try { flag = parseFlagFile(read(directory + name), directory + name); } catch { continue; }
    const { definition: d, identifier } = flag;
    if (modes.modes[d.key] !== "EVERYONE" || Date.parse(d.shippedOn) > cutoff || d.keep || d.releaseRisk?.highRisk) continue;
    const modeFile = `e2e/smoke/flag-modes/${d.key}.json`;
    if (existsSync(path.join(root, modeFile)) && JSON.stringify(JSON.parse(read(modeFile))) !== '{"mode":"EVERYONE"}') continue;
    const edits = new Map();
    let clean = true;
    for (const [file, source] of sources) {
      if (file === flag.path || (!source.includes(d.key) && !source.includes(identifier))) continue;
      if (/^src\/prisma\/migrations\/[^/]+\/migration\.sql$/.test(file)) {
        if (source.includes(identifier)) clean = false;
        continue;
      }
      const folded = forceFlagOn(file, source, identifier);
      if (folded == null || folded.includes(identifier) || folded.includes(d.key)) {
        if (!file.startsWith("tests/") || !requested?.includes(d.key)) clean = false;
      } else if (folded !== source) edits.set(file, folded);
    }
    if (clean) eligible.push({ ...flag, edits, modeFile });
  }
  const selected = requested ? requested.map((key) => {
    const flag = eligible.find((flag) => flag.definition.key === key);
    if (!flag) throw new Error(`Flag is not safely eligible: ${key}`);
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
  if (!runtime.includes("export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n") ||
      !runtime.includes("const RETIRED_CLIENT_FEATURE_FLAGS = {\n")) throw new Error("Missing retired flag registries");
  for (const key of summary.selected) {
    if (runtime.includes(`"${key}"`)) throw new Error(`Already retired: ${key}`);
    runtime = runtime.replace("export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n", `$&  "${key}",\n`)
      .replace("const RETIRED_CLIENT_FEATURE_FLAGS = {\n", `$&  "${key}": true,\n`);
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

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await retireExpiredFlags()));
}
