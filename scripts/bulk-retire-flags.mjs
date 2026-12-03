import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { removalWindowDays } from "../src/lib/flags/removalWindow.mjs";

const require = createRequire(import.meta.url);
const HOOKS_WITH_DEPS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);
const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_DIRECTORIES = new Set(["node_modules", ".next", "dist", "coverage", "generated"]);
const DEFINITIONS = "src/lib/flags/definitions/";
const RETIRED_MARKER = "export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n";
const MODES_FILE = "e2e/smoke/production-flag-modes.json";
const DAY_MS = 86_400_000;

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text, name) => new RegExp(`(?<![A-Za-z0-9_$-])${escapePattern(name)}(?![A-Za-z0-9_$-])`).test(text);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export function loadTypeScript() {
  if (process.env.FEATURE_FLAG_TYPESCRIPT_PATH) return require(path.resolve(process.env.FEATURE_FLAG_TYPESCRIPT_PATH));
  try { return require("typescript"); } catch { throw new Error("Set FEATURE_FLAG_TYPESCRIPT_PATH to a TypeScript package to fold flag consumers"); }
}

function parseSource(filePath, source, ts) {
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : filePath.endsWith(".jsx") ? ts.ScriptKind.JSX : /\.(?:ts|mts|cts)$/.test(filePath) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const file = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
  return file.parseDiagnostics.length ? null : file;
}
function wholeLineSpan(source, start, end) {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1, newline = source.indexOf("\n", end), lineEnd = newline < 0 ? source.length : newline + 1;
  return source.slice(lineStart, start).trim() !== "" || source.slice(end, lineEnd).trim() !== "" ? null : [lineStart, lineEnd];
}
function applyEdits(source, edits) {
  let cursor = source.length, next = source;
  for (const [start, end, text] of [...edits].sort((left, right) => right[0] - left[0] || right[1] - left[1])) {
    if (start < 0 || end < start || end > cursor) return null;
    next = next.slice(0, start) + text + next.slice(end);
    cursor = start;
  }
  return next;
}

export function foldFlagOnExtended(filePath, source, symbol, ts) {
  if (!mentions(source, symbol)) return source;
  let current = source;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = foldOnce(filePath, current, symbol, ts);
    if (next === null || next === current) return next;
    current = next;
  }
  return current;
}

function foldOnce(filePath, source, symbol, ts) {
  const file = parseSource(filePath, source, ts);
  if (!file) return null;
  const aliases = new Set(), bindings = [], edits = [];
  let blocked = false;
  const isSymbol = (node) => Boolean(node) && ts.isIdentifier(node) && node.text === symbol;
  const isCall = (node, name) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
  const finish = (text) => parseSource(filePath, text, ts) && !mentions(text, symbol) ? text : null;
  const lineEdit = (node) => {
    const span = wholeLineSpan(source, node.getStart(file), node.getEnd());
    if (span) edits.push([span[0], span[1], ""]); else blocked = true;
  };
  const hoist = (child) => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isVariableDeclarationList(child) && !(child.flags & ts.NodeFlags.BlockScoped)) blocked = true;
    ts.forEachChild(child, hoist);
  };
  function base(node) {
    if (ts.isParenthesizedExpression(node)) return base(node.expression);
    if (ts.isAwaitExpression(node)) {
      let call = node.expression;
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "catch") call = call.expression.expression;
      return isCall(call, "isFeatureEnabled") && isSymbol(call.arguments[0]) ? true : undefined;
    }
    if (ts.isCallExpression(node)) {
      if ((isCall(node, "useFlag") || isCall(node, "useFlagReady")) && isSymbol(node.arguments[0])) return true;
      return isCall(node, "Boolean") && node.arguments.length === 1 ? base(node.arguments[0]) : undefined;
    }
    return ts.isElementAccessExpression(node) && isSymbol(node.argumentExpression) ? true : undefined;
  }
  function value(node) {
    if (ts.isParenthesizedExpression(node)) return value(node.expression);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const inner = value(node.operand);
      return inner === undefined ? undefined : !inner;
    }
    return ts.isIdentifier(node) ? (aliases.has(node.text) ? true : undefined) : base(node);
  }
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && node.parent?.declarations?.length === 1 &&
        base(node.initializer) === true && ts.isVariableStatement(node.parent.parent)) {
      aliases.add(node.name.text); bindings.push(node.parent.parent);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  function isReference(node) {
    const parent = node.parent;
    if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isJsxAttribute(parent) && parent.name === node)) return false;
    return !ts.isImportSpecifier(parent) && !ts.isExportSpecifier(parent) && !ts.isImportClause(parent) && !ts.isNamespaceImport(parent);
  }
  function needsWrap(node) {
    const parent = node.parent;
    return ts.isBinaryExpression(parent) || ts.isPrefixUnaryExpression(parent) || ts.isAwaitExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition === node) ||
      ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node);
  }
  function swap(node, kept, wrap) {
    edits.push([node.getStart(file), kept.getStart(file), wrap ? "(" : ""], [kept.getEnd(), node.getEnd(), wrap ? ")" : ""]);
    visit(kept);
  }
  function retain(node, kept) {
    const first = ts.isBlock(kept) ? kept.statements[0] : null;
    if (ts.isBlock(kept) && kept.statements.length === 1 && !ts.isVariableStatement(first) && !ts.isFunctionDeclaration(first)) return swap(node, first, false);
    if (ts.isBlock(kept)) return swap(node, kept, false);
    edits.push([node.getStart(file), kept.getStart(file), "{ "], [kept.getEnd(), node.getEnd(), " }"]);
    visit(kept);
  }
  function visit(node) {
    if (bindings.includes(node)) return;
    const start = node.getStart(file), end = node.getEnd();
    if (ts.isIfStatement(node)) {
      const test = node.expression;
      if (!node.elseStatement && ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken &&
          ts.isIdentifier(test.operand) && aliases.has(test.operand.text) && ts.isReturnStatement(node.thenStatement) && !node.thenStatement.expression) return lineEdit(node);
      const folded = value(test);
      if (folded === undefined) return ts.forEachChild(node, visit);
      const kept = folded ? node.thenStatement : node.elseStatement, discarded = folded ? node.elseStatement : node.thenStatement;
      if (discarded) hoist(discarded);
      if (!kept || (ts.isBlock(kept) && !kept.statements.length)) {
        if (wholeLineSpan(source, start, end)) return lineEdit(node);
        return void edits.push([start, end, "{}"]);
      }
      return !ts.isBlock(kept) && !ts.isIfStatement(kept) ? swap(node, kept, false) : retain(node, kept);
    }
    if (ts.isConditionalExpression(node)) {
      const folded = value(node.condition);
      return folded === undefined ? ts.forEachChild(node, visit) : swap(node, folded ? node.whenTrue : node.whenFalse, needsWrap(node));
    }
    if (ts.isBinaryExpression(node)) {
      const isAnd = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken, isOr = node.operatorToken.kind === ts.SyntaxKind.BarBarToken;
      if ((isAnd || isOr) && value(node.left) !== undefined) return value(node.left) === isAnd ? swap(node, node.right, needsWrap(node)) : void edits.push([start, end, String(value(node.left))]);
      if ((isAnd || isOr) && value(node.right) !== undefined) return value(node.right) === isAnd ? swap(node, node.left, false) : void edits.push([start, end, String(value(node.right))]);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS_WITH_DEPS.has(node.expression.text) && node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) {
      const elements = node.arguments[1].elements;
      elements.forEach((element, index) => {
        if (!ts.isIdentifier(element) || !aliases.has(element.text)) return;
        const bounds = index < elements.length - 1 ? [element.getStart(file), elements[index + 1].getStart(file)]
          : index > 0 ? [elements[index - 1].getEnd(), element.getEnd()] : [element.getStart(file), element.getEnd()];
        edits.push([...bounds, ""]);
      });
      for (const argument of node.arguments) if (argument !== node.arguments[1]) visit(argument);
      return;
    }
    if (ts.isIdentifier(node) && isReference(node) && aliases.has(node.text)) return void edits.push([start, end, ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: true` : "true"]);
    if ([ts.isCallExpression, ts.isAwaitExpression, ts.isElementAccessExpression, ts.isParenthesizedExpression].some((guard) => guard(node)) && value(node) !== undefined) {
      return void edits.push([start, end, String(value(node))]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const statement of bindings) lineEdit(statement);
  if (blocked) return null;
  let current = applyEdits(source, edits);
  if (current == null) return null;
  for (let pass = 0; pass < 4; pass += 1) {
    const parsed = parseSource(filePath, current, ts);
    if (!parsed) return null;
    const used = new Set();
    const scan = (node) => { if (ts.isIdentifier(node) && isReference(node)) used.add(node.text); ts.forEachChild(node, scan); };
    scan(parsed);
    for (const alias of aliases) if (used.has(alias)) return null;
    const removable = [symbol, "useFlag", "useFlagReady", "isFeatureEnabled"].filter((name) => !used.has(name)), importEdits = [];
    for (const statement of parsed.statements) {
      const named = ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly && statement.importClause.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      const kept = named.elements.filter((element) => !removable.includes(element.name.text));
      if (kept.length === named.elements.length) continue;
      if (!kept.length) {
        const span = wholeLineSpan(current, statement.getStart(parsed), statement.getEnd());
        if (!span) return null;
        importEdits.push([span[0], span[1], ""]);
      } else importEdits.push([named.elements[0].getStart(parsed), named.elements.at(-1).getEnd(), kept.map((element) => element.getText(parsed)).join(", ")]);
    }
    if (!importEdits.length) return finish(current);
    current = applyEdits(current, importEdits);
    if (current == null) return null;
  }
  return finish(current);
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
function dueEntries(flagStates, definitions, now) {
  const rows = Array.isArray(flagStates) ? flagStates : Object.entries(flagStates ?? {}).map(([key, value]) => ({ key, ...value }));
  const releasedAt = (entry) => Date.parse(entry.releasedAt ?? entry.shippedOn ?? "");
  return rows.filter((entry) => entry && entry.mode === "EVERYONE" && !entry.keep &&
    !(typeof entry.removalTaskId === "number" && entry.removalTaskId > 0) &&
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
  const ts = loadTypeScript(), definitions = readDefinitions(root), due = dueEntries(flagStates, definitions, now);
  const sources = new Map([...codeFiles(root, "src"), ...codeFiles(root, "tests")].map((file) => [file, readFileSync(path.join(root, file), "utf8")]));
  const skippedByReason = {}, skip = (reason) => { skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1; };
  const consumers = (key, identifier) => [...sources.keys()].filter((file) => file.startsWith("src/") && file !== "src/lib/flags.ts" && !file.startsWith(DEFINITIONS) &&
    !file.startsWith("src/prisma/") && !file.startsWith("src/generated/") && (mentions(sources.get(file), identifier) || mentions(sources.get(file), key)));
  const foldable = [];
  for (const entry of due) {
    const identifier = definitions.get(entry.key)?.identifier;
    if (!identifier) { skip("no-definition"); continue; }
    const files = consumers(entry.key, identifier);
    if (files.some((file) => { const next = foldFlagOnExtended(file, sources.get(file), identifier, ts); return next === null || mentions(next, entry.key); })) { skip("unsafe-pattern"); continue; }
    foldable.push({ ...entry, identifier, files });
  }
  const selected = requested ? foldable.filter((entry) => requested.includes(entry.key)) : foldable.slice(0, count);
  if (requested) for (const key of requested) if (!selected.some((entry) => entry.key === key)) skip("not-due");
  const writes = new Map(), applied = [];
  for (const entry of selected) {
    const pending = new Map();
    if (entry.files.some((file) => { const next = foldFlagOnExtended(file, writes.get(file) ?? sources.get(file), entry.identifier, ts); pending.set(file, next); return next === null || mentions(next, entry.key); })) { skip("unsafe-pattern"); continue; }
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
