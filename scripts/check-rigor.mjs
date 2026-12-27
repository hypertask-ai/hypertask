#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const SIZE_SCRIPT = "scripts/check-file-size.mjs";
const STACK_BASELINE = "eslint-local-rules/legacy-stack-baseline.json";
const REFUSALS_BASELINE = "eslint-local-rules/caller-refusals-baseline.json";
const CONFIG_FILES = ["tsconfig.json", ".oxlintrc.json", SIZE_SCRIPT, STACK_BASELINE, REFUSALS_BASELINE];
const SOURCE = /^src\/.*\.(?:[cm]?[jt]s|[jt]sx)$/;
const MAX_BUFFER = 1024 ** 3;

const COMPILER_FLAGS = [
  "strict",
  "noFallthroughCasesInSwitch",
  "forceConsistentCasingInFileNames",
  "noImplicitOverride",
  "noImplicitReturns",
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
];
const STRICT_FAMILY = [
  "noImplicitAny", "strictNullChecks", "strictFunctionTypes", "strictBindCallApply", "strictPropertyInitialization",
  "noImplicitThis", "alwaysStrict", "useUnknownInCatchVariables", "strictBuiltinIteratorReturn",
];
const CORE_IDS = ["UserId", "AgentId", "TeamId", "ProjectId", "TaskId", "SectionId", "CommentId"];
const ID_MODULES = ["src/lib/ids", "src/lib/identity"];
const RAW_ID = /\b(?:user|agent|team|project|task|section|comment)Id\??:\s*(?:number|string)\b/;
const ID_NAMES = CORE_IDS.join("|");
const BRANDED_ID = String.raw`(?:\b(?:${ID_NAMES})\b(?:\[\])?|\x60\$\{(?:${ID_NAMES})\}\x60)`;
const UNBRANDED_ID = String.raw`(?:\b(?:number|string)\b|\b(?:${ID_NAMES.replaceAll("Id", "")})\[["']id["']\])(?:\[\])?`;
const UNION = String.raw`\s*\|\s*(?:(?:null|undefined)\s*\|\s*)*`;
const WIDENED_ID_UNION = new RegExp(`${BRANDED_ID}${UNION}${UNBRANDED_ID}|${UNBRANDED_ID}${UNION}${BRANDED_ID}`, "g");
const READS_JSON = /\b(?:req|request)\.json\(\)/;
const PARSES_SCHEMA = /(?<!\b(?:JSON|Date|path|qs))\.(?:safeParse|parse)(?:Async)?\(/;
const EMPTY_BLOCK = String.raw`\{(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*\}`;
const EMPTY_CATCH = new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*${EMPTY_BLOCK}`);
const SILENT_HANDLER = new RegExp(
  String.raw`\.catch\(\s*(?:\([^)]*\)|\w+)\s*=>\s*(?:null|undefined|void 0|${EMPTY_BLOCK}|\(\s*\{\s*\}\s*\))\s*,?\s*\)`,
);

const WORSE_WHEN_HIGHER = {
  compilerStrictness: ["missingFlags", "disabledStrictOptions"],
  apiBoundarySchemas: ["unparsedAppJson", "pagesApi"],
  brandedCoreIds: ["rawIdFiles", "widenedIdUnions"],
  zeroSilentCatches: ["silentCatchFiles"],
  zeroEscapeHatches: ["asAny", "tsSuppressions", "eslintDisables", "jsFiles", "oxlintUncovered"],
  zeroLegacyDebt: ["legacyLargeFiles", "sizeCeilings", "callerRefusals", "nookies", "taintedConsole", "axios"],
};
const WORSE_WHEN_LOWER = { brandedCoreIds: ["defined", "adopters"] };

const size = (value) => (typeof value === "number" ? value : Object.values(value).reduce((sum, entry) => sum + (typeof entry === "number" ? entry : 1), 0));
const ratio = (part, total) => (total === 0 ? 1 : part / total);
const toPct = (score, passing) => (passing ? 100 : Math.min(99.9, Math.round(score * 1000) / 10));
const countMatches = (sources, pattern) => sources.reduce((sum, [, text]) => sum + (text.match(pattern)?.length ?? 0), 0);
const pillar = (score, passing, details) => ({ pct: toPct(score, passing), passing, ...details });

function requireText(files, file) {
  if (files[file] === undefined) throw new Error(`Missing ${file}`);
  return files[file];
}

function requireKeys(object, keys, file) {
  for (const key of keys) {
    if (object[key] === null || typeof object[key] !== "object") throw new Error(`Missing ${key} in ${file}`);
  }
  return object;
}

function compilerStrictness(files) {
  const { compilerOptions } = requireKeys(JSON.parse(requireText(files, "tsconfig.json")), ["compilerOptions"], "tsconfig.json");
  const missingFlags = COMPILER_FLAGS.filter((flag) => compilerOptions[flag] !== true);
  const enabled = COMPILER_FLAGS.length - missingFlags.length;
  const disabledStrictOptions = STRICT_FAMILY.filter((option) => compilerOptions[option] === false);
  const score = enabled / (COMPILER_FLAGS.length + disabledStrictOptions.length);
  return pillar(score, missingFlags.length + disabledStrictOptions.length === 0, { enabled, missingFlags, disabledStrictOptions });
}

function apiBoundarySchemas(sources, baseline) {
  const routes = sources.filter(([file, text]) => /^src\/app\/(?:.*\/)?route\.tsx?$/.test(file) && READS_JSON.test(text));
  const parsed = routes.filter(([, text]) => PARSES_SCHEMA.test(text)).length;
  const unparsedAppJson = routes.length - parsed;
  const pagesApi = size(baseline.pagesApi);
  const score = ratio(parsed, routes.length + pagesApi);
  return pillar(score, unparsedAppJson + pagesApi === 0, { parsed, unparsedAppJson, pagesApi });
}

function importsIdModule(file, text) {
  return [...text.matchAll(/\bfrom\s+["']([^"']+)["']/g)].some(([, specifier]) => {
    const target = specifier.startsWith(".") ? path.posix.join(path.posix.dirname(file), specifier) : specifier.replace(/^@\//, "src/");
    return ID_MODULES.includes(target.replace(/\.ts$/, ""));
  });
}

function hasSymbolBrand(name, ids) {
  const [, body = ""] = ids.match(new RegExp(String.raw`\bexport\s+type\s+${name}\s*=((?:(?!\n\s*(?:export|declare|type|interface|const|function|import)\b)[^;])*)`)) ?? [];
  return [...body.matchAll(/&\s*\{\s*(?:readonly\s+)?\[(\w+)\]\s*:/g)].some(([, symbol]) =>
    new RegExp(String.raw`^\s*(?:export\s+)?declare\s+const\s+${symbol}\s*:\s*unique\s+symbol\b`, "m").test(ids));
}

function brandedCoreIds(files, sources) {
  const ids = files["src/lib/ids.ts"] ?? "";
  const identity = files["src/lib/identity.ts"] ?? "";
  const exported = (name) => new RegExp(String.raw`export\s+(?:type\s+${name}\b|(?:type\s+)?\{[^}]*\b${name}\b)`).test(ids);
  const declared = (name) => new RegExp(String.raw`export\s+type\s+${name}\s*=`).test(ids);
  const hasTagBrand = (name) => new RegExp(String.raw`brand\b[^;]*["']${name}["']`, "i").test(declared(name) ? ids : `${ids}\n${identity}`);
  const branded = (name) => hasTagBrand(name) || hasSymbolBrand(name, ids);
  const missing = [...CORE_IDS.filter((name) => !exported(name) || !branded(name)), ...["Result"].filter((name) => !exported(name))];
  const total = CORE_IDS.length + 1;
  const defined = total - missing.length;
  const scoped = sources.filter(([file]) => /^src\/(?:app\/api|lib)\//.test(file));
  const boundary = scoped.filter(([file]) => !ID_MODULES.includes(file.replace(/\.ts$/, "")));
  const adopters = boundary.filter(([file, text]) => importsIdModule(file, text)).length;
  const rawIdFiles = boundary.filter(([, text]) => RAW_ID.test(text)).length;
  const widenedIdUnions = countMatches(scoped, WIDENED_ID_UNION);
  const adoption = adopters === 0 ? 0 : adopters / (adopters + rawIdFiles);
  const passing = missing.length === 0 && adopters > 0 && rawIdFiles + widenedIdUnions === 0;
  return pillar((defined / total) * adoption, passing, { idsModulePresent: ids !== "", defined, missing, adopters, rawIdFiles, widenedIdUnions });
}

function zeroSilentCatches(sources) {
  const silentCatchFiles = sources.filter(([, text]) => EMPTY_CATCH.test(text) || SILENT_HANDLER.test(text)).length;
  const totalSrc = sources.length;
  return pillar((totalSrc - silentCatchFiles) / totalSrc, silentCatchFiles === 0, { silentCatchFiles, totalSrc });
}

function uncoveredOxlintScopes(config, sources) {
  const rule = "typescript/ban-ts-comment";
  const settings = [{ files: ["src/**/*.{ts,tsx}"], rules: config.rules }, ...(config.overrides ?? [])].filter((entry) => entry.rules?.[rule] !== undefined);
  const bans = ({ rules: { [rule]: setting } }) =>
    Array.isArray(setting) && setting[0] === "error" && ["ts-ignore", "ts-expect-error", "ts-nocheck"].every((directive) => setting[1]?.[directive] === true);
  const globs = settings.every(bans) ? settings.flatMap((entry) => entry.files) : [];
  const prefixes = globs.filter((glob) => /\*\*\/\*\.\{ts,tsx\}$/.test(glob)).map((glob) => glob.slice(0, glob.indexOf("*")));
  const scopes = new Set(["src/app/", "src/components/", ...sources.map(([file]) => file.match(/^src\/(?:[^/]+\/)?/)[0])]);
  return [...scopes].filter((scope) => !prefixes.some((prefix) => scope.startsWith(prefix))).sort();
}

function cleanShare(counts) {
  const values = Object.values(counts).map(size);
  const clean = values.filter((value) => value === 0).length;
  return pillar(clean / values.length, clean === values.length, counts);
}

function zeroEscapeHatches(files, sources) {
  const count = (pattern) => countMatches(sources, pattern);
  return cleanShare({
    asAny: count(/\bas any\b/g),
    tsSuppressions: count(/@ts-(?:ignore|expect-error|nocheck)\b/g),
    eslintDisables: count(/\beslint-disable\b/g),
    jsFiles: sources.filter(([file]) => /\.[cm]?jsx?$/.test(file)).length,
    oxlintUncovered: uncoveredOxlintScopes(JSON.parse(requireText(files, ".oxlintrc.json")), sources),
  });
}

function readSizeCeilings(text) {
  const [, maxLines] = text.match(/\bMAX_LINES\s*=\s*(\d+);/) ?? [];
  if (maxLines === undefined) throw new Error(`Missing MAX_LINES in ${SIZE_SCRIPT}`);
  const [, block] = text.match(/\bLEGACY_MAX_LINES\s*=\s*\{([\s\S]*?)\};/) ?? [];
  if (block === undefined) throw new Error(`Missing LEGACY_MAX_LINES in ${SIZE_SCRIPT}`);
  const entry = /["']([^"']+)["']\s*:\s*(\d+)\s*(?:,|$)/g;
  if (block.replace(entry, "").trim() !== "") throw new Error(`LEGACY_MAX_LINES in ${SIZE_SCRIPT} must map quoted paths to plain numbers`);
  const legacy = Object.fromEntries([...block.matchAll(entry)].map(([, file, limit]) => [file, Number(limit)]));
  return { legacy, all: { MAX_LINES: Number(maxLines), ...legacy } };
}

function zeroLegacyDebt(files, baseline) {
  const ceilings = readSizeCeilings(requireText(files, SIZE_SCRIPT));
  const debt = cleanShare({
    legacyLargeFiles: Object.keys(ceilings.legacy).length,
    callerRefusals: size(JSON.parse(requireText(files, REFUSALS_BASELINE))),
    nookies: size(baseline.nookies),
    taintedConsole: size(baseline.taintedConsole),
    axios: size(baseline.axios),
  });
  return { ...debt, sizeCeilings: ceilings.all };
}

export function evaluateRigor({ ref, files }) {
  const sources = Object.entries(files).filter(([file]) => SOURCE.test(file));
  if (sources.length === 0) throw new Error("Snapshot has no source files under src/");
  const baseline = requireKeys(JSON.parse(requireText(files, STACK_BASELINE)), ["pagesApi", "axios", "nookies", "taintedConsole"], STACK_BASELINE);
  const pillars = {
    compilerStrictness: compilerStrictness(files),
    apiBoundarySchemas: apiBoundarySchemas(sources, baseline),
    brandedCoreIds: brandedCoreIds(files, sources),
    zeroSilentCatches: zeroSilentCatches(sources),
    zeroEscapeHatches: zeroEscapeHatches(files, sources),
    zeroLegacyDebt: zeroLegacyDebt(files, baseline),
  };
  const results = Object.values(pillars);
  const passing = results.every((result) => result.passing);
  const average = results.reduce((sum, result) => sum + result.pct, 0) / results.length;
  return { ref, overallPct: toPct(average / 100, passing), passing, pillars };
}

export function findRegressions(base, head) {
  const compare = (counters, isWorse) =>
    Object.entries(counters).flatMap(([name, keys]) =>
      keys
        .map((key) => ({ counter: `${name}.${key}`, base: size(base.pillars[name][key]), head: size(head.pillars[name][key]) }))
        .filter(isWorse),
    );
  const baseCeilings = base.pillars.zeroLegacyDebt.sizeCeilings;
  const raisedCeilings = Object.entries(head.pillars.zeroLegacyDebt.sizeCeilings)
    .filter(([file, limit]) => limit > baseCeilings[file])
    .map(([file, limit]) => ({ counter: `zeroLegacyDebt.sizeCeilings ${file}`, base: baseCeilings[file], head: limit }));
  const overall = { counter: "overallPct", base: base.overallPct, head: head.overallPct };
  return [
    ...compare(WORSE_WHEN_HIGHER, (row) => row.head > row.base),
    ...compare(WORSE_WHEN_LOWER, (row) => row.head < row.base),
    ...raisedCeilings,
    ...(overall.head < overall.base ? [overall] : []),
  ];
}

const isMeasured = (file) => SOURCE.test(file) || CONFIG_FILES.includes(file);
const git = (cwd, args, input) => execFileSync("git", args, { cwd, input, maxBuffer: MAX_BUFFER });

function readRef(ref, cwd) {
  const commit = git(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString().trim();
  const entries = git(cwd, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString().split("\0").filter(Boolean)
    .map((line) => line.match(/^(\d+) \w+ (\w+)\t([\s\S]+)$/).slice(1))
    .filter(([mode, , file]) => mode.startsWith("100") && isMeasured(file));
  const output = git(cwd, ["cat-file", "--batch"], entries.map(([, sha]) => `${sha}\n`).join(""));
  const files = {};
  let offset = 0;
  for (const [, , file] of entries) {
    const start = output.indexOf("\n", offset) + 1;
    const end = start + Number(output.toString("utf8", offset, start).trim().split(" ")[2]);
    files[file] = output.toString("utf8", start, end);
    offset = end + 1;
  }
  return { ref, files };
}

function readWorkingTree(cwd) {
  const listed = git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).toString().split("\0");
  const present = [...new Set(listed)].filter((file) => isMeasured(file) && existsSync(path.join(cwd, file)));
  return { ref: "working-tree", files: Object.fromEntries(present.map((file) => [file, readFileSync(path.join(cwd, file), "utf8")])) };
}

function main() {
  const { values } = parseArgs({
    options: { ref: { type: "string" }, cwd: { type: "string" }, json: { type: "boolean" }, strict: { type: "boolean" }, "no-regression": { type: "string" } },
  });
  if (values.ref && values.cwd) throw new Error("Pass either --ref or --cwd, not both");
  const cwd = path.resolve(values.cwd ?? ".");
  const report = evaluateRigor(values.cwd ? readWorkingTree(cwd) : readRef(values.ref ?? "HEAD", cwd));
  const baseRef = values["no-regression"];
  const regressions = baseRef === undefined ? [] : findRegressions(evaluateRigor(readRef(baseRef, cwd)), report);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`rigor ${report.overallPct}% at ${report.ref}: ${report.passing ? "passing" : "not passing"}`);
    for (const [name, { pct, passing, ...details }] of Object.entries(report.pillars)) console.log(`${passing ? "PASS" : "FAIL"} ${name} ${pct}% ${JSON.stringify(details)}`);
  }
  for (const { counter, base, head } of regressions) console.error(`regressed ${counter}: ${base} -> ${head}`);
  if (regressions.length > 0 || (values.strict && !report.passing)) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(`check-rigor: ${error.message}`);
    process.exitCode = 2;
  }
}
