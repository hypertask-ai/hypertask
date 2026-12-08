#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { SKIP_DIRECTORIES } from "./lib/skip-metadata.mjs";

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const JS_EXT = /\.(js|jsx)$/;
const APP_ROUTE_EXT = /\/route\.(ts|js|mjs|cjs)$/;
const SKIP_META_KEYS = new Set([
  "rule",
  "owner",
  "expires",
  "description",
  "version",
  "metadata",
  "schemaVersion",
]);

const HATCH_PATTERNS = {
  asAny: /\bas\s+any\b/g,
  colonAny: /:\s*any\b(?!\w)/g,
  genericAny: /<\s*any\s*>/g,
  tsIgnore: /@ts-ignore\b/g,
  tsExpectError: /@ts-expect-error\b/g,
  tsNocheck: /@ts-nocheck\b/g,
  eslintDisable: /eslint-disable/g,
};

const AXIOS_IMPORT = /from\s+['"]axios['"]|require\(['"]axios['"]\)/;
const NOOKIES_IMPORT = /from\s+['"]nookies['"]|require\(['"]nookies['"]\)/;
const SCHEMA_LIB_IMPORT = /from\s+['"](?:zod|valibot|yup|@\/lib\/validation[^'"]*)['"]|require\(['"](?:zod|valibot|yup)['"]\)/;
const SCHEMA_PARSE_CALL = /\.(?:safeParse|safeParseAsync|parseAsync)\s*\(|\b(?<!JSON\.)(?<!Date\.)(?<!URL\.)[A-Za-z_$][\w$]*Schema\.parse\s*\(/;
const INCOMING_JSON_READ = /\b(?:req|request)\.json\s*\(/;
const FRAMEWORK_TYPES = /\b(NextRequest|NextApiRequest|NextApiResponse|NextResponse)\b/;
const RULE_SKIP_DIR = new RegExp(
  `^(?:${SKIP_DIRECTORIES.map((dir) => dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
);
const BASELINE_FILE_NAME = /(?:^|\/)[^/]*(?:baseline|suppressions)[^/]*\.json$/i;
const NON_RULE_SKIP_FILES = new Set(["config/app-project-performance-baseline.json"]);
const PATH_TOKEN = /`([^`\s]+\.(?:mjs|cjs|js|ts|sh|yml|yaml|json))`/g;

function countLines(text) {
  if (text.length === 0) return 0;
  const parts = text.split("\n").length;
  return text.endsWith("\n") ? parts - 1 : parts;
}

function listTrackedFiles(root, prefix) {
  const args = ["ls-files", "-z"];
  if (prefix) args.push(prefix);
  const raw = execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return raw
    .split("\0")
    .filter(Boolean)
    .filter((rel) => {
      const full = path.join(root, rel);
      return existsSync(full) && statSync(full).isFile();
    });
}

function readRequiredFile(root, relPath) {
  const full = path.join(root, relPath);
  if (!existsSync(full) || !statSync(full).isFile()) {
    throw new Error(`INCONCLUSIVE: missing required input ${relPath}`);
  }
  return readFileSync(full, "utf8");
}

function countJsonSkipEntries(parsed) {
  if (Array.isArray(parsed)) return parsed.length;
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.entries)) return parsed.entries.length;
    let total = 0;
    for (const [key, value] of Object.entries(parsed)) {
      if (SKIP_META_KEYS.has(key)) continue;
      if (Array.isArray(value)) total += value.length;
      else if (value && typeof value === "object") total += Object.keys(value).length;
      else total += 1;
    }
    return total;
  }
  return 1;
}

function extractStaticDataAndLegacyCount(fileSizeScript) {
  const staticData = new Set();
  const staticBlock = fileSizeScript.match(/STATIC_DATA\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/);
  if (staticBlock) {
    for (const match of staticBlock[1].matchAll(/["']([^"']+)["']/g)) {
      staticData.add(match[1]);
    }
  }
  const legacyBlock = fileSizeScript.match(/LEGACY_MAX_LINES\s*=\s*\{([\s\S]*?)\};/);
  let legacyMaxLinesEntries = 0;
  if (legacyBlock) {
    legacyMaxLinesEntries = (legacyBlock[1].match(/^\s*["'][^"']+["']\s*:\s*\d+/gm) ?? []).length;
  }
  return { staticData, legacyMaxLinesEntries };
}

function findTsNamedDirectories(allTracked) {
  const found = new Set();
  for (const rel of allTracked) {
    if (!rel.startsWith("src/")) continue;
    const segments = rel.split("/");
    segments.pop();
    for (let i = 1; i <= segments.length; i += 1) {
      const dir = segments.slice(0, i).join("/");
      if (/\.(ts|tsx)$/.test(dir)) found.add(dir);
    }
  }
  return [...found].sort();
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function hasRealSchemaValidation(text) {
  const code = stripComments(text);
  return SCHEMA_LIB_IMPORT.test(code) && SCHEMA_PARSE_CALL.test(code);
}

export function measureRepo(root) {
  const skipListsRaw = readRequiredFile(root, "scripts/lib/skip-lists.json");
  const tsconfigRaw = readRequiredFile(root, "tsconfig.json");
  const fileSizeRaw = readRequiredFile(root, "scripts/check-file-size.mjs");
  const ruleChecksRaw = readRequiredFile(root, ".claude/reference/rule-checks.md");

  const skipListsMap = JSON.parse(skipListsRaw);
  const registeredSkipPaths = new Set(Object.keys(skipListsMap));
  const skipListBreakdown = {};
  let skipListEntries = 0;
  let skipListJsonFiles = 0;
  for (const rel of Object.keys(skipListsMap).sort()) {
    if (!rel.endsWith(".json")) continue;
    skipListJsonFiles += 1;
    const raw = readRequiredFile(root, rel);
    const count = countJsonSkipEntries(JSON.parse(raw));
    skipListBreakdown[rel] = count;
    skipListEntries += count;
  }

  const allTracked = listTrackedFiles(root);
  const unregisteredSkipLists = allTracked
    .filter(
      (rel) =>
        RULE_SKIP_DIR.test(rel) &&
        BASELINE_FILE_NAME.test(rel) &&
        !NON_RULE_SKIP_FILES.has(rel) &&
        !registeredSkipPaths.has(rel),
    )
    .sort();
  for (const rel of unregisteredSkipLists) {
    const count = countJsonSkipEntries(JSON.parse(readFileSync(path.join(root, rel), "utf8")));
    skipListBreakdown[`UNREGISTERED:${rel}`] = count;
    skipListEntries += count;
  }

  const tsconfig = JSON.parse(tsconfigRaw);
  const compilerOptions = tsconfig.compilerOptions ?? {};
  const missingStrictFlags = [];
  if (compilerOptions.strict !== true) missingStrictFlags.push("strict");
  if (compilerOptions.noUncheckedIndexedAccess !== true) {
    missingStrictFlags.push("noUncheckedIndexedAccess");
  }
  if (compilerOptions.exactOptionalPropertyTypes !== true) {
    missingStrictFlags.push("exactOptionalPropertyTypes");
  }
  if (compilerOptions.allowJs === true) missingStrictFlags.push("allowJs:false");

  const { staticData, legacyMaxLinesEntries } = extractStaticDataAndLegacyCount(fileSizeRaw);

  const trackedSrc = allTracked.filter((rel) => rel.startsWith("src/"));
  const trackedSrcCode = trackedSrc.filter((rel) => CODE_EXT.test(rel));

  const hatchBreakdown = Object.fromEntries(Object.keys(HATCH_PATTERNS).map((k) => [k, 0]));
  let escapeHatches = 0;
  let jsFilesInSrc = 0;
  let filesOver500 = 0;
  let filesOver800 = 0;
  let filesOver1000 = 0;
  let totalSrcLoc = 0;
  let axiosFiles = 0;
  let nookiesFiles = 0;
  let unvalidatedAppJsonRoutes = 0;
  let unvalidatedPagesBodyRoutes = 0;
  let frameworkTypesInDomain = 0;
  let pathsWithSpaces = 0;

  for (const rel of trackedSrc) {
    if (rel.includes(" ")) pathsWithSpaces += 1;
  }

  for (const rel of trackedSrcCode) {
    if (JS_EXT.test(rel)) jsFilesInSrc += 1;
    const text = readFileSync(path.join(root, rel), "utf8");
    const lines = countLines(text);
    totalSrcLoc += lines;

    if (!staticData.has(rel)) {
      if (lines > 1000) filesOver1000 += 1;
      if (lines > 800) filesOver800 += 1;
      if (lines > 500) filesOver500 += 1;
    }

    for (const [kind, rx] of Object.entries(HATCH_PATTERNS)) {
      const hits = (text.match(rx) ?? []).length;
      hatchBreakdown[kind] += hits;
      escapeHatches += hits;
    }

    if (AXIOS_IMPORT.test(text)) axiosFiles += 1;
    if (NOOKIES_IMPORT.test(text)) nookiesFiles += 1;

    if (rel.startsWith("src/app/api/") && APP_ROUTE_EXT.test(rel)) {
      if (INCOMING_JSON_READ.test(text) && !hasRealSchemaValidation(text)) {
        unvalidatedAppJsonRoutes += 1;
      }
    }

    if (rel.startsWith("src/pages/api/") && /\.(ts|js|mjs|cjs)$/.test(rel)) {
      if (
        (text.includes("req.body") || text.includes("req.query")) &&
        !hasRealSchemaValidation(text)
      ) {
        unvalidatedPagesBodyRoutes += 1;
      }
    }

    if (
      (rel.startsWith("src/utils/controllers/") || rel.startsWith("src/lib/")) &&
      FRAMEWORK_TYPES.test(text)
    ) {
      frameworkTypesInDomain += 1;
    }
  }

  const pagesApiFiles = trackedSrc.filter((rel) => rel.startsWith("src/pages/api/")).length;
  const appApiRoutes = trackedSrc.filter(
    (rel) => rel.startsWith("src/app/api/") && APP_ROUTE_EXT.test(rel),
  ).length;
  const mcpServerFiles = trackedSrc.filter((rel) => rel.startsWith("src/lib/mcp-server/")).length;
  const tsNamedDirectories = findTsNamedDirectories(allTracked);

  let unenforcedRules = 0;
  let brokenRuleGatePaths = 0;
  for (const line of ruleChecksRaw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed.split("|").map((c) => c.trim());
    if (
      cells.length < 3 ||
      cells[1] === "Rule" ||
      cells[1] === "Constraint" ||
      cells[1].startsWith("---")
    ) {
      continue;
    }
    const enforcedCell = cells[2];
    if (/nothing yet/i.test(enforcedCell)) {
      unenforcedRules += 1;
      continue;
    }
    const citedPaths = [...enforcedCell.matchAll(PATH_TOKEN)].map((m) => m[1]);
    if (citedPaths.length === 0) {
      unenforcedRules += 1;
    } else {
      for (const p of citedPaths) {
        if (!existsSync(path.join(root, p))) brokenRuleGatePaths += 1;
      }
    }
  }

  return {
    root,
    summary: {
      trackedSrcCodeFiles: trackedSrcCode.length,
      totalSrcLoc,
      appApiRoutes,
    },
    metrics: {
      skipListEntries,
      skipListJsonFiles,
      unregisteredSkipLists: unregisteredSkipLists.length,
      escapeHatches,
      missingStrictFlags: missingStrictFlags.length,
      jsFilesInSrc,
      filesOver500,
      filesOver800,
      filesOver1000,
      legacyMaxLinesEntries,
      pagesApiFiles,
      axiosFiles,
      nookiesFiles,
      mcpServerFiles,
      unenforcedRules,
      brokenRuleGatePaths,
      unvalidatedAppJsonRoutes,
      unvalidatedPagesBodyRoutes,
      frameworkTypesInDomain,
      pathsWithSpaces,
      tsNamedDirectories: tsNamedDirectories.length,
    },
    details: {
      skipListBreakdown,
      unregisteredSkipLists,
      hatchBreakdown,
      missingStrictFlags,
      tsNamedDirectories,
    },
  };
}

export function compareScorecards(baseline, current, options = {}) {
  const { minFileRatio = 0.85, allowMassDeletion = false } = options;
  const regressions = [];
  const improvements = [];
  for (const [key, baseValue] of Object.entries(baseline.metrics)) {
    const curValue = current.metrics[key];
    if (typeof curValue !== "number" || typeof baseValue !== "number") {
      throw new Error(`INCONCLUSIVE: metric ${key} missing in baseline or current scorecard`);
    }
    const delta = curValue - baseValue;
    if (delta > 0) regressions.push({ metric: key, baseline: baseValue, current: curValue, delta });
    if (delta < 0) improvements.push({ metric: key, baseline: baseValue, current: curValue, delta });
  }
  const baseMissing = new Set(baseline.details?.missingStrictFlags ?? []);
  const curMissing = new Set(current.details?.missingStrictFlags ?? []);
  for (const flag of curMissing) {
    if (!baseMissing.has(flag)) {
      regressions.push({
        metric: `strictFlagDisabled:${flag}`,
        baseline: 0,
        current: 1,
        delta: 1,
      });
    }
  }
  const baseFiles = baseline.summary?.trackedSrcCodeFiles;
  const curFiles = current.summary?.trackedSrcCodeFiles;
  if (
    !allowMassDeletion &&
    typeof baseFiles === "number" &&
    typeof curFiles === "number" &&
    curFiles < baseFiles * minFileRatio
  ) {
    regressions.push({
      metric: "massDeletionFloor",
      baseline: baseFiles,
      current: curFiles,
      delta: curFiles - baseFiles,
    });
  }
  return { ok: regressions.length === 0, regressions, improvements };
}

function formatTable(report) {
  const m = report.metrics;
  const rows = [
    ["Target 1: JSON skip-list entries", m.skipListEntries, 0],
    ["Target 1: JSON skip-list files", m.skipListJsonFiles, 0],
    ["Target 1: Unregistered baseline files", m.unregisteredSkipLists, 0],
    ["Target 2: Type/lint escape hatches", m.escapeHatches, 0],
    ["Target 2: Missing tsconfig strict flags", m.missingStrictFlags, 0],
    ["Target 2: JS/JSX files in src/", m.jsFilesInSrc, 0],
    ["Target 3: Non-data files > 500 lines", m.filesOver500, 0],
    ["Target 3: Non-data files > 800 lines", m.filesOver800, 0],
    ["Target 3: Non-data files > 1000 lines", m.filesOver1000, 0],
    ["Target 3: LEGACY_MAX_LINES entries", m.legacyMaxLinesEntries, 0],
    ["Target 4: Pages Router API files", m.pagesApiFiles, 0],
    ["Target 4: axios imports in src/", m.axiosFiles, 0],
    ["Target 4: nookies imports in src/", m.nookiesFiles, 0],
    ["Target 4: Legacy mcp-server files", m.mcpServerFiles, 0],
    ["Target 5: Unenforced rules (nothing yet)", m.unenforcedRules, 0],
    ["Target 5: Broken rule gate file paths", m.brokenRuleGatePaths, 0],
    ["Target 6: Raw App Router .json() routes", m.unvalidatedAppJsonRoutes, 0],
    ["Target 6: Raw Pages Router body routes", m.unvalidatedPagesBodyRoutes, 0],
    ["Target 6: Next types in controllers/lib", m.frameworkTypesInDomain, 0],
    ["Target 6: Tracked src/ paths with spaces", m.pathsWithSpaces, 0],
    ["Target 6: Directories ending in .ts/.tsx", m.tsNamedDirectories, 0],
  ];
  const header = `AI Readiness Scorecard (${report.summary.trackedSrcCodeFiles} tracked files, ${report.summary.totalSrcLoc} LOC)`;
  const lines = [header, "=".repeat(header.length)];
  for (const [label, current, target] of rows) {
    lines.push(`${label.padEnd(42)} ${String(current).padStart(6)}  (target: ${target})`);
  }
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  let root = process.cwd();
  let jsonMode = false;
  let comparePath = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--root") root = path.resolve(args[++i]);
    else if (arg === "--json") jsonMode = true;
    else if (arg === "--compare") comparePath = path.resolve(args[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }

  const report = measureRepo(root);

  if (comparePath) {
    if (!existsSync(comparePath)) {
      throw new Error(`INCONCLUSIVE: missing baseline file ${comparePath}`);
    }
    const baseline = JSON.parse(readFileSync(comparePath, "utf8"));
    const diff = compareScorecards(baseline, report);
    if (jsonMode) {
      console.log(JSON.stringify({ report, diff }, null, 2));
    } else {
      console.log(formatTable(report));
      console.log("");
      for (const item of diff.improvements) {
        console.log(`IMPROVED  ${item.metric}: ${item.baseline} -> ${item.current} (${item.delta})`);
      }
      for (const item of diff.regressions) {
        console.error(`REGRESSED ${item.metric}: ${item.baseline} -> ${item.current} (+${item.delta})`);
      }
      if (diff.improvements.length === 0 && diff.regressions.length === 0) {
        console.log("UNCHANGED: all metrics equal to baseline");
      }
    }
    process.exit(diff.ok ? 0 : 1);
  }

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
