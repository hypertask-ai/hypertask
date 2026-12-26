#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { readCatalog, identity, collectSources } = createRequire(import.meta.url)("./model-diff");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OPENROUTER = "https://openrouter.ai/api/v1/models";
const CATALOG = "src/lib/aiModelOptions.ts";
const ALIASES = "src/lib/aiModelAliases.ts";
const LADDER = "src/lib/systemModelLadder.ts";
const FLOORS = ".github/scripts/model-watch.allowlist.json";
const KEEPS_PREVIOUS = new Set(["src/lib/ai/tools/constants.ts", "src/app/api/ai/_lib/editorAi.ts", "src/app/api/ai/chat/stream/modelFallback.ts"]);
const GATEWAY_PREFIX = { "x-ai": "spacexai", "z-ai": "zai", qwen: "alibaba", moonshot: "moonshotai", zhipu: "zai", xai: "spacexai" };
const VERSION = /\d+(?:[.-]\d{1,2}(?!\d))*/;
const SNAPSHOT = /-\d{4}(?=-fast$|$)/;
const PREMIUM_USD_PER_TOKEN = 5 / 1_000_000;

const tail = (id) => id.split("/").at(-1);
const versionOf = (text) => (text.match(VERSION)?.[0] ?? "0").replaceAll("-", ".");
const shapeOf = (id) => tail(id).replace(VERSION, "#").replace(SNAPSHOT, "").replace(/-preview$/, "");

function compare(a, b) {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) return (left[i] ?? 0) - (right[i] ?? 0);
  }
  return 0;
}

function normalize(source) {
  return (source?.data ?? []).map((row) => {
    const [provider, ...name] = row.id.split("/");
    return { id: `${GATEWAY_PREFIX[provider] ?? provider}/${name.join("/")}`, released: Number(row.released ?? row.created ?? 0),
      price: Number(row.pricing?.input ?? row.pricing?.prompt ?? 0) };
  });
}

function newest(definition, option, rows) {
  const current = rows.find((row) => tail(row.id) === tail(option.model));
  const pinned = definition.modelClass.match(VERSION)?.[0];
  const [version, dated] = [versionOf(option.model), SNAPSHOT.test(option.model)];
  return rows.filter((row) => {
    const next = versionOf(row.id);
    const delta = compare(next, version);
    return row.id.startsWith(`${GATEWAY_PREFIX[definition.provider] ?? definition.provider}/`) &&
      shapeOf(row.id) === shapeOf(option.model) && !row.id.endsWith("-preview") &&
      (!pinned || `${next}.`.startsWith(`${pinned}.`)) &&
      !(current && row.released < current.released) &&
      !(row.price > PREMIUM_USD_PER_TOKEN && !(current?.price > PREMIUM_USD_PER_TOKEN)) &&
      (delta > 0 ? dated || !SNAPSHOT.test(row.id)
        : delta === 0 && dated && SNAPSHOT.test(row.id) && current && row.released > current.released);
  }).sort((a, b) => compare(versionOf(a.id), versionOf(b.id)) || a.released - b.released).at(-1);
}

export function planUpdates(catalog, sources) {
  const gateway = normalize(sources.gateway);
  const listed = new Set(gateway.map((row) => row.id));
  const all = [...gateway, ...normalize(sources.openrouter).filter((row) => !listed.has(row.id))];
  if (!all.length) throw new Error("No model catalog available");
  return catalog.definitions.flatMap((definition) => {
    const options = catalog.options.filter((option) => option.modelKey === definition.key);
    const next = newest(definition, options[0], options[0].source === "gateway" ? gateway : all);
    if (!next) return [];
    const [from, to] = [versionOf(options[0].model), versionOf(next.id)];
    const bump = (text) => text.replace(from, to).replace(/[- ]preview$/i, "");
    const slug = (text) => definition.provider === "anthropic"
      ? text.replace(from.replaceAll(".", "-"), to.replaceAll(".", "-")) : bump(text);
    const key = slug(definition.key);
    const renames = new Map([[definition.key, key], [definition.label, bump(definition.label)]]);
    const retired = {};
    for (const option of options) {
      const id = key + option.id.slice(definition.key.length);
      const model = option.source === "gateway" ? next.id : tail(next.id);
      renames.set(option.id, id).set(option.title, option.title.replace(definition.label, bump(definition.label)).replace(from, to));
      renames.set(option.model, model).set(`${definition.provider}/${option.model}`, `${definition.provider}/${model}`);
      if (option.directModel) renames.set(option.directModel, slug(option.directModel));
      if (id !== option.id) retired[option.id] = id;
      if (option.source === "gateway") retired[option.model] = id;
    }
    const changed = [...renames].filter(([old, value]) => old !== value);
    return [{ modelClass: definition.modelClass, from: options[0].model, to: next.id, renames: changed, retired }];
  });
}

function appendRows(text, name, rows) {
  const fresh = Object.entries(rows).filter(([old]) => !text.includes(`  "${old}": `));
  return text.replace(new RegExp(`(const ${name}[^=]*= \\{[\\s\\S]*?)\\n\\};`), (_, body) =>
    `${[body, ...fresh.map(([old, value]) => `  "${old}": "${value}",`)].join("\n")}\n};`);
}

function rename(line, file, [old, value]) {
  if (KEEPS_PREVIOUS.has(file) && line === `  "${old}",`) return `  "${value}",\n${line}`;
  if (KEEPS_PREVIOUS.has(file) && line.startsWith(`  "${old}": `)) return `  "${value}": "${old}",\n${line}`;
  return line.replaceAll(`"${old}"`, `"${value}"`);
}

export function applyUpdates(files, updates) {
  const result = { ...files };
  for (const { to, renames, retired } of updates) {
    for (const file of Object.keys(result).filter((name) => name !== FLOORS)) {
      const hadSlug = Object.keys(retired).filter((old) => old.includes("/") && result[file].includes(`"${old}"`));
      for (const change of renames) {
        result[file] = result[file].split("\n").map((line) => rename(line, file, change)).join("\n");
      }
      if (file === ALIASES) result[file] = appendRows(result[file], "RETIRED_OPTION_ID_ALIASES", retired);
      if (file === LADDER) result[file] = appendRows(result[file], "RETIRED_SYSTEM_MODEL_SLUGS", Object.fromEntries(hadSlug.map((old) => [old, to])));
    }
    const floors = JSON.parse(result[FLOORS]);
    const watched = floors.watch[to.split("/")[0]];
    const { family } = identity(to);
    if (watched?.[family] && compare(versionOf(to), watched[family]) > 0) watched[family] = versionOf(to);
    result[FLOORS] = `${JSON.stringify(floors, null, 2)}\n`;
  }
  return Object.fromEntries(Object.entries(result).filter(([file, text]) => text !== files[file]));
}

export function readFiles() {
  const sources = readdirSync(path.join(ROOT, "src"), { recursive: true }).filter((file) => /\.tsx?$/.test(file)).map((file) => `src/${file}`);
  return Object.fromEntries([...sources, FLOORS].map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]));
}

async function main(args) {
  const [mode, flag, fixture] = args;
  if (!["--check", "--apply"].includes(mode) || (flag && (flag !== "--fixture" || !fixture)) || args.length > 3) {
    throw new Error("Usage: node scripts/model-auto-update.mjs --check|--apply [--fixture path]");
  }
  const sources = fixture ? JSON.parse(readFileSync(fixture, "utf8")) : {
    ...await collectSources({ env: {} }),
    openrouter: await fetch(OPENROUTER, { signal: AbortSignal.timeout(30_000) }).then((response) => response.ok ? response.json() : {}, () => ({})),
  };
  const files = readFiles();
  const updates = planUpdates(readCatalog(files[CATALOG]), sources);
  for (const { modelClass, from, to } of updates) console.log(`- ${modelClass}: ${from} -> ${to}`);
  if (!sources.gateway?.data) console.error("Vercel catalog unavailable; gateway-routed classes were not checked");
  if (mode === "--check") process.exitCode = updates.length ? 1 : 0;
  else for (const [file, text] of Object.entries(applyUpdates(files, updates))) writeFileSync(path.join(ROOT, file), text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 2; });
}
