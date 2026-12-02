// Picks the subset of tests worth running for a PR's changed files.
//
// PRs pay for the full suite on every push while Vercel's instant rollback is
// the real safety net for staging. So the PR lane runs only the tests that
// reference something the PR touched; the full suite still runs post-merge on
// staging (ci-build.yml push path), with auto-revert on red.
//
// Usage: node .github/scripts/select-tests.mjs [changed-file ...]
//        (reads newline-separated paths from stdin when no args are given)
// Prints "ALL" to run everything, otherwise one test path per line.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { discoverTestFiles } from "../../scripts/test-inventory.mjs";

const root = process.cwd();
const testsRoot = path.join(root, "tests");

// Touching any of these invalidates the whole selection premise (dependency
// graph, schema, tsconfig, the test runner itself), so run everything.
const WIDE_PATTERNS = [
  /^package(-lock)?\.json$/,
  /^prisma\//,
  /^tsconfig.*\.json$/,
  /^next\.config\./,
  /^eslint\.config\./,
  /^middleware\./,
  /^src\/middleware\./,
  /^scripts\/(run-tests|test-inventory)\.mjs$/,
  /^\.github\/scripts\/(?:select-tests|shard-tests|shard-containers)\.mjs$/,
  /^\.github\/scripts\/ci-change-scope\.cjs$/,
];

// The pick is worth sharding as a list only while it saves real work. Once it
// covers nearly the whole suite the list buys nothing back, so run everything:
// the same fallback as a dependency change, decided from the measured pick
// rather than from how many shared files the PR happened to touch (HYCI-28: a
// count of five shared files used to mean all 1846 test files).
const WIDE_PICK_SHARE = 0.9;
const TOTAL_CHANGE_THRESHOLD = 40;

// Cheap suites that guard the runner and the demo path regardless of scope.
const ALWAYS = [
  "tests/test-inventory.test.cjs",
  "tests/demo-smoke.test.cjs",
  "tests/file-size-limit.test.cjs",
];

// Import-graph reachability. The path-substring match alone missed tests that
// import a changed file through a relative or "@/" specifier (YPER4-238: a
// lease script change skipped tests/ai-chat-cancellation.test.ts). A test is
// now selected when it can reach a changed file through imports, requires,
// path.join/resolve calls or any path-like string literal, transitively
// through src/, scripts/ and test helpers. Whatever cannot be resolved widens
// the selection, never narrows it.
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json"];
const LITERAL_RE = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const JOIN_RE = /\b(?:path\.)?(?:join|resolve)\(/g;
const STATIC_ARGUMENT = String.raw`\s*(?:["'\x60)]|(?:path\.)?(?:join|resolve)\(|process\.env\.FEATURE_FLAG_TYPESCRIPT_PATH\s*\))`;
const DYNAMIC_RE = new RegExp(String.raw`\b(?:require|import)\((?!${STATIC_ARGUMENT})`);

const DYNAMIC_G = new RegExp(DYNAMIC_RE.source, "g");

// Loader shims (YPER4-267). Tests load a TypeScript file with a small helper:
// load("src/lib/x.ts", stubs) transpiles the file and hands it a require hook
// like `(request) => stubs[request] ?? require(request)`. That inner require
// forwards a specifier somebody else asked for, so on its own it says nothing
// about unknown dependencies: the file the loader reads is named by a literal
// at the call site (already an edge) and its own imports are traced from that
// file. Such a require is not "dynamic". The loader is dangerous only when it
// is called with a path the picker cannot read.
const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else", "do", "try"]);
const FN_RE =
  /\bfunction\s*([A-Za-z_$][\w$]*)?\s*\(|\(([^()]*)\)\s*=>|(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>|(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*\{/g;

// Index of the closer matching the opener at `open`, or -1.
function matchClose(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// End of an expression-bodied arrow that starts at `from`.
function expressionEnd(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if ((c === ";" || c === ",") && depth === 0) return i;
  }
  return text.length;
}

function functionRanges(text) {
  const fns = [];
  FN_RE.lastIndex = 0;
  let m;
  while ((m = FN_RE.exec(text))) {
    let name = m[1] ?? "";
    let params = m[2] ?? m[3] ?? m[5] ?? "";
    let after = FN_RE.lastIndex;
    if (m[4] !== undefined) {
      if (KEYWORDS.has(m[4])) continue;
      name = m[4];
    }
    let start;
    let end;
    if (m[2] !== undefined || m[3] !== undefined) {
      start = after + text.slice(after).match(/^\s*/)[0].length;
      end = text[start] === "{" ? matchClose(text, start) : expressionEnd(text, start);
    } else {
      if (text[after - 1] === "(") {
        const close = matchClose(text, after - 1);
        if (close === -1) continue;
        params = text.slice(after, close);
        after = close + 1;
        start = after + text.slice(after).match(/^\s*/)[0].length;
        if (text[start] !== "{") continue;
      } else start = after - 1;
      end = matchClose(text, start);
    }
    if (end === -1) continue;
    if (!name) {
      const before = text.slice(Math.max(0, m.index - 80), m.index);
      const decl = /(?:(?:\b(?:const|let|var)\s+|\bexports\.)([A-Za-z_$][\w$]*)\s*=|[{,]\s*([A-Za-z_$][\w$]*)\s*:)\s*(?:async\s*)?$/.exec(before);
      if (decl) name = decl[1] ?? decl[2];
    }
    const ids = params
      .split(",")
      .map((p) => /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?:=|$)/.exec(p)?.[1]);
    const sandbox = /\bnew\s+Function\s*\([^()]*\)\s*\(\s*$/.test(text.slice(0, m.index));
    fns.push({ name, params: new Set(ids), first: ids[0], start, end, sandbox });
  }
  return fns;
}

// Splits non-literal require/import calls into loader shims (the argument is a
// parameter of an enclosing function) and genuinely dynamic ones.
function classifyDynamic(text, allowLoaders) {
  const loaders = new Set();
  let dynamic = false;
  const fns = functionRanges(text);
  const masked = maskNonCode(text);
  const loaderBindings = new Set();
  for (const call of masked.matchAll(/\b(createJiti|createRequire)\s*\(/g)) {
    const binding = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:[\w$.]+|require\s*\([^()]*\))\s*\.\s*)?$/.exec(masked.slice(0, call.index));
    if (call[1] === "createRequire") {
      if (binding) loaderBindings.add(binding[1]);
      else dynamic = true;
      continue;
    }
    const close = matchClose(masked, call.index + call[0].length - 1);
    const chained = close === -1 ? null : /^\s*\(/.exec(masked.slice(close + 1));
    if (allowLoaders && chained) {
      loaders.add("createJiti");
      const rest = text.slice(close + 1 + chained[0].length);
      const arg = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(rest) ??
        /^\s*(?:path\.)?(?:join|resolve)\(\s*root\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*[,)]/.exec(rest);
      const around = fns.filter((f) => f.start <= call.index && call.index <= f.end);
      if (arg && around.some((f) => f.name && f.first === arg[1])) {
        for (const f of around) if (f.name) loaders.add(f.name);
      }
    } else if (!allowLoaders || !binding || close === -1) dynamic = true;
    else {
      loaders.add(binding[1]);
      loaderBindings.add(binding[1]);
    }
  }
  const calls = loaderBindings.size === 0 ? DYNAMIC_G : new RegExp(
    `${DYNAMIC_RE.source}|(?<![\\w$.])(?:${[...loaderBindings].map((n) => n.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})\\s*\\((?!${STATIC_ARGUMENT})`,
    "g",
  );
  calls.lastIndex = 0;
  let m;
  while ((m = calls.exec(text))) {
    const arg = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(text.slice(calls.lastIndex));
    const around = fns.filter((f) => f.start <= m.index && m.index <= f.end);
    const guard = /\bif\s*\(([^;{}]*)\)\s*return\s*$/.exec(text.slice(0, m.index));
    if (
      allowLoaders && arg && guard &&
      /^if\b[\s\S]*\breturn\s*$/.test(masked.slice(guard.index, m.index)) &&
      around.some((f) => f.sandbox && f.first === arg[1])
    ) {
      const excluded = guard[1].split("&&").map((part) => {
        const prefix = /^\s*!([\w$]+)\.startsWith\((["'])([^"']+)\2\)\s*$/.exec(part);
        if (prefix?.[1] === arg[1]) return prefix[3];
        if (part.trim() === `!path.isAbsolute(${arg[1]})`) return "/";
        return null;
      });
      if (excluded.every(Boolean) && [".", "/", "@/", "src/", "scripts/"].every((p) => excluded.includes(p))) continue;
    }
    // Only test files and test helpers may hide a forwarding require behind a
    // loader (their callers are validated). In src/ and scripts/, and for a
    // loader with no traceable name (module.exports = (p) => require(p)), the
    // file stays unresolvable.
    const names = around.map((f) => f.name).filter((n) => n && n !== "require" && n !== "import");
    // Only the first argument of a loader call is validated, so only the first
    // parameter may flow into a require.
    if (!allowLoaders || !arg || !around.some((f) => f.first === arg[1]) || names.length === 0) {
      dynamic = true;
      continue;
    }
    for (const n of names) loaders.add(n);
  }
  return { dynamic, loaders };
}

// Same-length copy of `text` with comments and string contents blanked out so
// identifier scans ignore them. Code inside template `${...}` is kept.
function maskNonCode(text) {
  const out = text.split("");
  const blank = (a, b) => {
    for (let k = a; k < b && k < text.length; k++) if (text[k] !== "\n") out[k] = " ";
  };
  const stack = [];
  let cur = 0;
  let i = 0;
  let inTemplate = false;
  while (i < text.length) {
    const c = text[i];
    if (inTemplate) {
      if (c === "\\") { blank(i, i + 2); i += 2; continue; }
      if (c === "`") { inTemplate = false; blank(i, i + 1); i++; continue; }
      if (c === "$" && text[i + 1] === "{") {
        blank(i, i + 2);
        stack.push(cur);
        cur = 0;
        inTemplate = false;
        i += 2;
        continue;
      }
      blank(i, i + 1);
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      const e = text.indexOf("\n", i);
      const end = e === -1 ? text.length : e;
      blank(i, end);
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e === -1 ? text.length : e + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1;
      blank(i, k + 1);
      i = k + 1;
    } else if (c === "`") {
      inTemplate = true;
      blank(i, i + 1);
      i++;
    } else {
      if (c === "{") cur++;
      else if (c === "}") {
        if (cur === 0 && stack.length > 0) {
          cur = stack.pop();
          inTemplate = true;
          blank(i, i + 1);
        } else cur--;
      }
      i++;
    }
  }
  return out.join("");
}

const LOADER_ARG_OK =new Set(["__dirname", "root"]);
const callCache = new Map();
const rangeCache = new Map();
const rangesOf = (file, text) => {
  if (!rangeCache.has(file)) rangeCache.set(file, functionRanges(text));
  return rangeCache.get(file);
};

// Literal paths `text` passes to `name(...)`, as [{ lit, bases }], or null when
// any use of the name is not a direct call with a traced argument (a plain string
// literal or a path.join/resolve of literals and __dirname/root).
function loaderLiterals(file, text, name, loaders) {
  const key = `${file}\0${name}\0${[...loaders].sort().join(",")}`;
  if (callCache.has(key)) return callCache.get(key);
  const masked = maskNonCode(text);
  const ranges = rangesOf(file, text);
  const localScopes = [];
  if (!analyze(file).dynamic && !analyze(file).loaders.has(name)) {
    const declarations = new RegExp(`\\bfunction\\s+${name}\\s*\\(|\\b(?:const|let|var)\\s+${name}\\s*=\\s*(?:\\([^()]*\\)|[\\w$]+)\\s*=>`, "g");
    for (const decl of masked.matchAll(declarations)) {
      const blocks = [];
      for (let i = 0; i < decl.index; i++) {
        if (masked[i] === "{") blocks.push(i);
        else if (masked[i] === "}") blocks.pop();
      }
      const start = blocks.at(-1) ?? 0;
      const end = blocks.length ? matchClose(masked, start) : text.length;
      if (!/\bcreateJiti\b/.test(masked.slice(start, end))) localScopes.push({ start, end });
    }
  }
  const escaped = name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const re = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "g");
  let bad = new RegExp(`\\[\\s*(?:"${escaped}"|'${escaped}'|\`${escaped}\`)\\s*\\]`).test(text);
  const lits = [];
  let m;
  while (!bad && (m = re.exec(masked))) {
    const at = m.index;
    const before = masked.slice(0, at).trimEnd();
    const next = masked.slice(at + name.length);
    if (!/\.$/.test(before) && localScopes.some((f) => f.start <= at && at <= f.end)) continue;
    // The loader's own definition.
    if (/\bfunction\s*\*?$/.test(before) || /\b(?:const|let|var)$/.test(before)) continue;
    if (/\bexports\s*\.$/.test(before) && /^\s*=(?!=)/.test(next)) continue;
    if (/[{,]$/.test(before) && /^\s*:\s*(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(next)) continue;
    if (new RegExp(`\\bexports\\s*\\.\\s*${name}\\s*=\\s*$`).test(before) && /^\s*(?:;|$)/.test(next)) continue;
    if (/\bimport$/.test(before) && /^\s+from\b/.test(next)) continue;
    const call = /^\s*\(/.exec(next);
    if (!call) {
      // Binding without a rename: `{ name } = require(...)`, `import { name }`,
      // `export { name }`, `module.exports = { name }`. Everything else is a
      // reference the picker cannot follow (.map(name), alias, bind, spread).
      let ok = false;
      if (/[{,:]$/.test(before) && /^\s*[,}]/.test(next)) {
        let depth = 0;
        let j = at - 1;
        for (; j >= 0; j--) {
          if (masked[j] === "}") depth++;
          else if (masked[j] === "{") {
            if (depth === 0) break;
            depth--;
          }
        }
        const close = j >= 0 ? matchClose(masked, j) : -1;
        if (close !== -1) {
          const tail = masked.slice(close + 1);
          const head = masked.slice(0, j).trimEnd();
          ok =
            /^\s*=\s*(?:await\s+)?require\s*\(/.test(tail) ||
            /^\s*from\b/.test(tail) ||
            /\bexport$/.test(head) ||
            /\bexports\s*=$/.test(head);
        }
      }
      if (ok) continue;
      bad = true;
      break;
    }
    let open = at + name.length + call[0].length - 1;
    if (name === "createJiti") {
      const factoryClose = matchClose(masked, open);
      const chained = factoryClose === -1 ? null : /^\s*\(/.exec(masked.slice(factoryClose + 1));
      if (!chained) continue;
      open = factoryClose + chained[0].length;
    }
    // Method definition `name(params) {`.
    const closeCall = matchClose(masked, open);
    if (closeCall !== -1 && /^\s*\{/.test(masked.slice(closeCall + 1)) && !/\.$/.test(before)) continue;
    const rest = text.slice(open + 1);
    // A nested call that forwards the enclosing loader's own first parameter
    // unchanged adds nothing; its callers are checked instead. Any other nested
    // call is validated like a normal call.
    const fwd = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(rest) ??
      /^\s*(?:path\.)?(?:join|resolve)\(\s*root\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*[,)]/.exec(rest);
    if (fwd && ranges.some((f) =>
      (f.name && loaders.has(f.name) || f.sandbox && ranges.some((parent) =>
        parent.name && analyze(file).loaders.has(parent.name) && parent.start < f.start && f.end < parent.end
      )) && f.first === fwd[1] && f.start <= at && at <= f.end
    )) continue;
    const plain = /^\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`$]*)`)\s*[,)]/.exec(rest);
    if (plain) {
      lits.push({ lit: plain[1] ?? plain[2] ?? plain[3], bases: ["caller", "loader", "root"] });
      continue;
    }
    const j = /^\s*(?:path\.)?(?:join|resolve)\(/.exec(rest);
    if (j) {
      const inner = open + 1 + j[0].length - 1;
      const close = matchClose(text, inner);
      if (close !== -1) {
        const args = text.slice(inner + 1, close).split(",").map((a) => a.trim());
        const prefix = joinRefs(text.slice(inner - j[0].length + 1, close + 1), path.posix.dirname(file))[0];
        const entry = ranges.find((f) => !f.name && f.first === args.at(-1) && f.start <= at && at <= f.end);
        const enumeration = entry && /\b([\w$]+)\(\)\.map\(\s*\([\w$]+\)\s*=>\s*$/.exec(text.slice(0, entry.start));
        const scan = enumeration && new RegExp(`\\bconst\\s+${enumeration[1]}\\s*=\\s*\\(\\)\\s*=>\\s*fs\\.readdirSync\\(\\s*([\\w$]+)\\s*\\)\\.filter\\(\\s*\\(([\\w$]+)\\)\\s*=>\\s*\\2\\s*!==\\s*(?:"[^"\\n]*"|'[^'\\n]*')\\s*\\)\\.sort\\(\\)\\s*;`).exec(text);
        const directory = scan && new RegExp(`\\bconst\\s+${scan[1]}\\s*=\\s*((?:path\\.)?join\\(\\s*root\\s*,\\s*(?:"[^"\\n]*"|'[^'\\n]*')\\s*\\))\\s*;`).exec(text);
        if (args[0] === "root" && prefix?.prefix && prefix.ref.includes("/") && directory &&
          joinRefs(directory[1], path.posix.dirname(file))[0]?.ref === prefix.ref &&
          args.slice(1, -1).every((a) => /^(?:"[^"]*"|'[^']*'|`[^`$]*`)$/.test(a))) continue;
        if (args.every((a) => LOADER_ARG_OK.has(a) || /^(?:"[^"]*"|'[^']*'|`[^`$]*`)$/.test(a))) {
          const base = args[0] === "__dirname" ? "caller" : args[0] === "root" ? "root" : "";
          const segs = args
            .map((a) => /^(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)$/.exec(a))
            .filter(Boolean)
            .map((x) => x[1] ?? x[2] ?? x[3]);
          if (segs.length === 0) {
            bad = true;
            break;
          }
          lits.push({ lit: path.posix.join(...segs), bases: base ? [base] : ["caller", "loader", "root"] });
          continue;
        }
      }
    }
    bad = true;
  }
  const result = bad ? null : lits;
  callCache.set(key, result);
  return result;
}

const analysisCache = new Map();
const existsCache = new Map();
const isFile = (rel) => {
  if (!existsCache.has(rel)) {
    let ok = false;
    try {
      ok = fs.statSync(path.join(root, rel)).isFile();
    } catch {}
    existsCache.set(rel, ok);
  }
  return existsCache.get(rel);
};
const clean = (p) => {
  const n = path.posix.normalize(p).replace(/^(\.\.\/)+/, "");
  return n === "." || n === ".." ? "" : n.replace(/\/$/, "");
};

// Top-level string-literal arguments of every path.join/resolve call. A call
// with a non-literal argument after its first literal is a prefix ("src/lib/").
function joinRefs(text, dir) {
  const out = [];
  JOIN_RE.lastIndex = 0;
  let m;
  while ((m = JOIN_RE.exec(text))) {
    let i = JOIN_RE.lastIndex;
    let depth = 1;
    let arg = "";
    const args = [];
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      if (depth === 0) break;
      if (c === "," && depth === 1) {
        args.push(arg.trim());
        arg = "";
      } else arg += c;
    }
    args.push(arg.trim());
    const base = args[0] === "__dirname" ? dir : "";
    const segs = [];
    let prefix = false;
    for (const a of args) {
      const lit = /^(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)$/.exec(a);
      if (lit) segs.push(lit[1] ?? lit[2] ?? lit[3]);
      else if (segs.length > 0) {
        prefix = true;
        break;
      }
    }
    if (segs.length === 0) continue;
    const ref = clean(path.posix.join(base, ...segs));
    if (ref) out.push({ ref, prefix });
  }
  return out;
}

function analyze(file) {
  if (analysisCache.has(file)) return analysisCache.get(file);
  const result = { edges: new Set(), refs: [], dynamic: false, loaders: new Set(), text: "" };
  analysisCache.set(file, result);
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, file), "utf8");
  } catch {
    return result;
  }
  if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) return result;
  result.text = text;
  const dir = path.posix.dirname(file);
  // path.join(root, "src") is mostly the "@/" alias shim. A bare top-level
  // directory only counts as a dependency on its whole tree when the file
  // also walks directories (contract tests that scan every source file).
  const walks = /\b(?:readdir(?:Sync)?|opendir|glob(?:Sync)?|walk\w*|collect\w*Files|ls-files)\b/.test(text);
  // Only an import/require specifier is a module edge. fs.cpSync("src/utils", …)
  // and path.join("src", "utils") name the directory even when index.ts exists.
  const specifierAt = (index) =>
    /(?:\bfrom\s*|\b(?:require|import)(?:\.resolve)?\s*\(|(?:^|[^\w$.])import\s*)$/.test(
      text.slice(Math.max(0, index - 160), index).trimEnd(),
    );
  const add = (ref, prefix, specifier) => {
    if (!ref) return;
    if (!ref.includes("/") && !walks) return;
    const resolved = [];
    if (!prefix) {
      for (const ext of EXTENSIONS) {
        for (const cand of [ref + ext, `${ref}/index${ext}`]) {
          if (isFile(cand)) resolved.push(cand);
        }
      }
      for (const cand of resolved) result.edges.add(cand);
    }
    if (prefix || walks || resolved.length === 0 || !specifier) result.refs.push({ ref, prefix });
  };
  for (const m of text.matchAll(LITERAL_RE)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? "";
    const cut = raw.indexOf("${");
    const lit = cut === -1 ? raw : raw.slice(0, cut);
    const prefix = cut !== -1;
    const specifier = specifierAt(m.index);
    if (!lit.includes("/") && !lit.startsWith(".")) continue;
    if (lit.startsWith("./") || lit.startsWith("../")) {
      add(clean(path.posix.join(dir, lit)), prefix, specifier);
    } else if (lit.startsWith("@/")) add(`src/${lit.slice(2)}`, prefix, specifier);
    else if (!lit.startsWith("@") && !lit.startsWith("/")) add(clean(lit), prefix, specifier);
  }
  for (const { ref, prefix } of joinRefs(text, dir)) add(ref, prefix, false);
  // Any non-literal require/import makes the file unresolvable, whatever else
  // it resolves.
  const masked = maskNonCode(text);
  if (DYNAMIC_RE.test(text) || /\b(?:createJiti|createRequire)\s*\(/.test(masked)) {
    const { dynamic, loaders } = classifyDynamic(text, file.startsWith("tests/"));
    result.dynamic = dynamic;
    result.loaders = loaders;
  }
  if (/\brequire\s*\([^)]*\)\s*\[/.test(masked)) result.dynamic = true;
  return result;
}

const refMatches = ({ ref, prefix }, file) =>
  file === ref || file.startsWith(`${ref}/`) || (prefix && file.startsWith(ref));

// Which changed files can this test reach? An unresolvable dynamic
// require/import in the test or a test helper makes it reach everything (null).
export function reaches(testFile, changed) {
  const hit = new Set();
  const weak = new Set();
  const seen = new Set([testFile]);
  const queue = [testFile];
  const loaders = new Set();
  const loaderDirs = new Map();
  const prefixes = [];
  const visit = () => {
    while (queue.length > 0) {
    const file = queue.pop();
    const { edges, refs, dynamic, loaders: found } = analyze(file);
    prefixes.push(...refs.filter((ref) => ref.prefix));
    for (const name of found) {
      loaders.add(name);
      if (!loaderDirs.has(name)) loaderDirs.set(name, new Set());
      loaderDirs.get(name).add(path.posix.dirname(file));
    }
    // Reaching any unresolvable file (test, helper, src, script) means the
    // real dependencies are unknown, so the test always runs.
    if (dynamic) return false;
    if (changed.includes(file)) hit.add(file);
    for (const ref of refs) {
      for (const c of changed) {
        if (c === ref.ref) hit.add(c);
        else if (refMatches(ref, c)) weak.add(c);
      }
    }
    for (const next of edges) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
    return true;
  };
  if (!visit()) return null;
  // A loader shim is only safe while every call names its file with a literal
  // that resolves to a real file. The literal is tried against the caller's
  // dir, the loader file's dir and the repo root; each match is an edge, and no
  // match leaves the test untraceable. New edges may add loaders, so repeat.
  const done = new Set();
  for (let again = true; again; ) {
    again = false;
    for (const file of [...seen]) {
      if (loaders.size === 0) break;
      if (!file.startsWith("tests/")) continue;
      const { text } = analyze(file);
      for (const name of [...loaders]) {
        let dirCount = 0;
        for (const set of loaderDirs.values()) dirCount += set.size;
        const key = `${file}\0${name}\0${loaders.size}\0${dirCount}`;
        if (done.has(key)) continue;
        done.add(key);
        const lits = loaderLiterals(file, text, name, loaders);
        if (lits === null) return null;
        for (const { lit, bases } of lits) {
          const dirs = { caller: path.posix.dirname(file), root: "" };
          const cands = new Set();
          const rels = lit.startsWith("@/") ? [`src/${lit.slice(2)}`] : [lit];
          for (const b of bases) {
            const baseDirs = b === "loader" ? [...(loaderDirs.get(name) ?? [])] : [dirs[b]];
            for (const bd of baseDirs) for (const r of rels) cands.add(clean(path.posix.join(bd, r)));
          }
          let found = [...cands].some((ref) => prefixes.some((prefix) => refMatches(prefix, ref)));
          for (const ref of cands) {
            for (const ext of EXTENSIONS) {
              for (const cand of [ref + ext, `${ref}/index${ext}`]) {
                // A candidate the PR deletes or renames no longer exists but is
                // still an edge.
                if (changed.includes(cand)) {
                  hit.add(cand);
                  found = true;
                }
                if (!isFile(cand)) continue;
                found = true;
                if (!seen.has(cand)) {
                  seen.add(cand);
                  queue.push(cand);
                  again = true;
                }
              }
            }
          }
          if (!found) return null;
        }
      }
    }
    if (queue.length > 0 && !visit()) return null;
  }
  return { hit, weak };
}

const isTest = (file) => /^tests\/.*\.test\.(cjs|ts)$/.test(file);

// The result is interpolated into a shell command line, and a PR controls the
// filenames it adds. Anything outside this set is not passed through.
const isShellSafe = (file) => /^[A-Za-z0-9._/-]+$/.test(file);

export async function selectTests(changed) {
  const files = changed.map((f) => f.trim()).filter(Boolean);
  if (files.length === 0) return "ALL";
  if (files.length > TOTAL_CHANGE_THRESHOLD) return "ALL";
  if (files.some((f) => WIDE_PATTERNS.some((p) => p.test(f)))) return "ALL";

  // The inventory is the runner's own list, so a deleted or renamed test never
  // reaches it and nested suites (tests/security/) are included.
  const { supported } = await discoverTestFiles({ root, testsRoot });
  const inventory = new Set(supported);
  const tests = supported.map((file) => [
    file,
    fs.readFileSync(path.join(root, file), "utf8"),
  ]);
  const sources = files.filter((f) => !isTest(f));
  const reachable = new Map(supported.map((t) => [t, reaches(t, sources)]));
  const changedTests = new Set(files.filter((f) => isTest(f) && inventory.has(f)));
  const selected = new Set(changedTests);
  // A test that compiles another test's source runs that file's fixtures in its
  // own process, so a fixture change has to run every file that loads it
  // (HYCI-69: a fixture edit passed its own file and broke all seven hosts).
  for (const fixture of changedTests) {
    const name = path.posix.basename(fixture);
    for (const [candidate, contents] of tests) {
      if (changedTests.has(candidate)) continue;
      if (contents.includes(fixture) || contents.includes(name)) selected.add(candidate);
    }
  }
  // Directory and prefix references (a test that scans a folder) select a test
  // but are not proof that the file is covered, and a test with an unresolvable
  // require runs for every change: neither may end the ALL check below.
  const weak = new Set();

  for (const file of files) {
    if (isTest(file)) continue;
    // Match on the repo-relative path only. A basename stem also matches tests
    // that merely mention the word, which reads as coverage the file does not
    // have.
    const matches = tests.filter(
      ([t, contents]) =>
        contents.includes(file) ||
        (reachable.get(t) !== null && reachable.get(t).hit.has(file)),
    );
    // Nothing references this file, so the heuristic has no opinion about it.
    // Judged per file, and tests changed by this PR do not count: a test that
    // merely names the file would otherwise buy the PR out of the suite.
    if (matches.every(([t]) => changedTests.has(t))) return "ALL";
    for (const [testPath] of matches) selected.add(testPath);
    for (const [t] of tests) {
      if (reachable.get(t) !== null && reachable.get(t).weak.has(file)) weak.add(t);
    }
  }

  // No test mentions anything the PR touched: the heuristic has no opinion, so
  // fall back to the suite rather than reporting a vacuous green.
  if (selected.size === 0) return "ALL";

  for (const t of weak) selected.add(t);
  for (const [t] of tests) if (reachable.get(t) === null) selected.add(t);
  for (const file of ALWAYS) if (inventory.has(file)) selected.add(file);
  // A pick this wide is the whole suite with extra steps: run everything.
  if (selected.size >= inventory.size * WIDE_PICK_SHARE) return "ALL";
  const result = [...selected].sort();
  // Dropping an unsafe path would quietly shrink the run; widen instead.
  return result.every(isShellSafe) ? result : "ALL";
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const input = args.length > 0 ? args : fs.readFileSync(0, "utf8").split("\n");
  const result = await selectTests(input);
  console.log(result === "ALL" ? "ALL" : result.join("\n"));
}
