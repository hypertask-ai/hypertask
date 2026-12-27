const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const ts = require("typescript");
const root = path.resolve(__dirname, "../..");
const requireRoot = createRequire(path.join(root, "package.json"));
const plainLanguageTicketStubs = require("./plain-language-ticket-stubs.cjs");
const blockingStubs = require("./mcp-task-list-blocking-stubs.cjs");
const { createAiFundingStub } = require("./ai-funding-stub.cjs");
const transpileCache = new Map();

function loadModule(file, stubs = {}, options = {}) {
  const cache = options.cache ?? new Map();
  const globals = options.globals ?? {};
  const prelude = Object.keys(globals).map((name) => `const ${name} = __harnessGlobals[${JSON.stringify(name)}];`).join("");
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    if (filename.endsWith(".json")) {
      const exports = JSON.parse(fs.readFileSync(filename, "utf8"));
      cache.set(filename, { exports });
      return exports;
    }
    const mod = { exports: {} };
    cache.set(filename, mod);
    const localRequire = createRequire(filename.startsWith(`${root}${path.sep}`) ? filename : path.join(root, "package.json"));
    const stat = fs.statSync(filename);
    const transpileKey = `${filename}\0${stat.mtimeMs}\0${stat.size}`;
    let source = transpileCache.get(transpileKey);
    if (source === undefined) {
      source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        fileName: filename.endsWith(".mjs") ? filename.replace(/\.mjs$/, ".ts") : filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      }).outputText;
      if (transpileCache.size >= 2000) transpileCache.delete(transpileCache.keys().next().value);
      transpileCache.set(transpileKey, source);
    }
    new Function("require", "module", "exports", "__filename", "__dirname", "__harnessGlobals", prelude ? withPrelude(source, prelude) : source)(
      (specifier) => {
        const listImport = blockingStubs.resolveListImport(specifier);
        if (listImport !== undefined && !(specifier in stubs)) return listImport;
        if (specifier in require("./stub-map.cjs").waitingActivityStubs && !(specifier in stubs)) return require("./stub-map.cjs").waitingActivityStubs[specifier];
        if (specifier in stubs) {
          const stub = specifier === "@/utils/controllers/projects/getAllIncludes"
            ? blockingStubs.mergeGetAllIncludesStub(stubs[specifier])
            : stubs[specifier];
          return stub && Object.hasOwn(stub, "default") ? { __esModule: true, ...stub } : stub;
        }
        if (specifier === "@/utils/controllers/tasks/attachOpenBlockingTasks" && !(specifier in stubs)) {
          return blockingStubs.attachOpenBlockingTasksStub;
        }
        if (specifier === "@/lib/blockingTasks" && !filename.endsWith("blockingTasks.ts") && !(specifier in stubs)) {
          return blockingStubs.blockingTasksMapperStub;
        }
        if (specifier in plainLanguageTicketStubs) return plainLanguageTicketStubs[specifier];
        if (specifier === "@/utils/controllers/logs/quietPersonalLog") return require("./stub-map.cjs").quietPersonalLogStub();
        if (specifier === "@/utils/controllers/tasks/userCommentCounts") return { userCommentCountsByTaskId: async () => new Map() };
        if (specifier === "@/lib/savedViews/boardDefaultSubtasks" && !(specifier in stubs)) {
          return { boardDefaultShowsSubtasks: async () => false };
        }
        if (specifier === "@/app/api/ai/_lib/aiFunding" && !(specifier in stubs) && !filename.endsWith("aiFunding.ts")) {
          return createAiFundingStub(stubs);
        }
        if (!specifier.startsWith("@/") && !specifier.startsWith(".") && !specifier.startsWith("src/") && !specifier.startsWith("scripts/") && !path.isAbsolute(specifier)) return localRequire(specifier);
        const base = specifier.startsWith("@/") ? path.join(root, "src", specifier.slice(2)) :
          specifier.startsWith("src/") || specifier.startsWith("scripts/") ? path.join(root, specifier) : path.resolve(path.dirname(filename), specifier);
        if ([base, `${base}.ts`].includes(path.join(root, "src/lib/flags/definitions/index.generated.ts"))) return require("./flag-files.cjs").load("src/lib/flags/definitions/index.generated.ts");
        const target = [base, ...[".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"].map(ext => base + ext)]
          .find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (!target) throw new Error(`Missing module: ${specifier} from ${filename}`);
        if (target === path.join(root, "src/lib/flags/keys.ts")) return require("./flag-files.cjs").load("src/lib/flags/keys.ts");
        if (target === path.join(root, "src/lib/flags/definitions.ts")) return require("./flag-files.cjs").load("src/lib/flags/definitions.ts");
        if (/\.s?css$/.test(target)) return {};
        return load(target);
      }, mod, mod.exports, filename, path.dirname(filename), globals,
    );
    return mod.exports;
  }
  return load(path.resolve(root, file));
}

function loadSource(source, stubs = {}, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "harness-source-"));
  const filename = path.join(directory, options.tsx ? "module.tsx" : "module.ts");
  fs.writeFileSync(filename, source);
  try {
    return loadModule(filename, stubs, options);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function withPrelude(source, prelude) {
  const directive = /^(['"])use strict\1;/.exec(source);
  return directive ? `${directive[0]}${prelude}${source.slice(directive[0].length)}` : prelude + source;
}

const stubContexts = new WeakMap();
function stubModule(context, specifier, exports) {
  const filename = resolvedModule(specifier);
  if (!stubContexts.has(context)) {
    const previous = new Map();
    stubContexts.set(context, previous);
    context.after(() => {
      for (const [id, cached] of previous) {
        if (cached) require.cache[id] = cached;
        else delete require.cache[id];
      }
      stubContexts.delete(context);
    });
  }
  const previous = stubContexts.get(context);
  if (!previous.has(filename)) previous.set(filename, require.cache[filename]);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

function resolvedModule(specifier) {
  return requireRoot.resolve(specifier.startsWith("src/") ? path.join(root, specifier) : specifier);
}

function reloadModule(specifier) {
  delete require.cache[resolvedModule(specifier)];
}

function findElement(element, type) {
  if (Array.isArray(element)) {
    for (const child of element) {
      const found = findElement(child, type);
      if (found) return found;
    }
  } else if (element && typeof element === "object") {
    if (element.type === type) return element;
    return findElement(element.props?.children, type);
  }
}

function asPagesHandler({ POST }) {
  return async (req, res) => {
    const response = await POST(new Request("https://example.invalid", { method: "POST", body: JSON.stringify(req.body) }));
    const text = await response.text();
    return res.status(response.status).json(text ? JSON.parse(text) : null);
  };
}

module.exports = { loadModule, asPagesHandler, loadSource, stubModule, reloadModule, findElement, root };
