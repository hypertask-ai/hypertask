const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const DIRECTORY = path.resolve(__dirname, "../../src/app/api/ai/_lib");
const PREFIX = "./modelProvider";
const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];

const NODE_GLOBALS = {
  AbortController,
  AbortSignal,
  Buffer,
  ReadableStream,
  TransformStream,
  WritableStream,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
  clearInterval,
  clearTimeout,
  console,
  crypto: globalThis.crypto,
  fetch: globalThis.fetch,
  performance,
  process,
  queueMicrotask,
  setInterval,
  setTimeout,
  structuredClone: globalThis.structuredClone,
};

function withModelProviderModules(fallback, globals = {}) {
  const cache = new Map();
  const sandboxGlobals = { ...NODE_GLOBALS, ...globals };
  const owned = (specifier) => specifier.startsWith(PREFIX);

  const resolveFile = (specifier) => {
    const base = path.resolve(DIRECTORY, specifier);
    const target = [base, ...EXTENSIONS.map((extension) => `${base}${extension}`)]
      .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    if (!target) throw new Error(`Cannot resolve ${specifier} from ${DIRECTORY}`);
    return target;
  };

  const load = (filename) => {
    if (cache.has(filename)) return cache.get(filename).exports;
    const loaded = { exports: {} };
    cache.set(filename, loaded);
    const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const requireLocal = (specifier) => (owned(specifier) ? load(resolveFile(specifier)) : fallback(specifier));
    vm.runInContext(source, vm.createContext({
      ...sandboxGlobals,
      module: loaded,
      exports: loaded.exports,
      require: requireLocal,
      jitiImport: async (specifier) => requireLocal(specifier),
      __filename: filename,
      __dirname: path.dirname(filename),
    }), { filename });
    return loaded.exports;
  };

  return (specifier) => (owned(specifier) ? load(resolveFile(specifier)) : fallback(specifier));
}

module.exports = { withModelProviderModules };
