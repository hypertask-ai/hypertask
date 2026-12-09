const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./loadModule.cjs");

const DIRECTORY = path.resolve(__dirname, "../../src/app/api/ai/_lib");
const PREFIX = "./modelProvider";
const SIBLING_MODULES = new Set(["./byokKeysHelpers"]);
const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];

const owned = (specifier) => SIBLING_MODULES.has(specifier) || (specifier.startsWith(PREFIX) && specifier !== PREFIX);

function resolveFile(specifier) {
  const base = path.resolve(DIRECTORY, specifier);
  const target = [base, ...EXTENSIONS.map((extension) => `${base}${extension}`)]
    .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (!target) throw new Error(`Cannot resolve ${specifier} from ${DIRECTORY}`);
  return target;
}

function withModelProviderModules(fallback, globals = {}) {
  const cache = new Map();
  const stubs = new Proxy({}, {
    has: (_target, specifier) => typeof specifier === "string" && !owned(specifier),
    get: (_target, specifier) => fallback(specifier),
  });
  return (specifier) => (owned(specifier)
    ? loadModule(resolveFile(specifier), stubs, { cache, globals })
    : fallback(specifier));
}

module.exports = { withModelProviderModules };
