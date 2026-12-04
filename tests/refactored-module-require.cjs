const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { loadModule } = require("./helpers/loadModule.cjs");

function createRefactoredModuleRequire(directory, mocks) {
  const cache = new Map();
  const localRequire = createRequire(path.join(directory, "entry.cjs"));
  return (specifier) => {
    if (specifier in mocks) return mocks[specifier];
    if (!specifier.startsWith(".")) return localRequire(specifier);
    const base = path.resolve(directory, specifier);
    const file = [base, `${base}.ts`, `${base}.tsx`].find((candidate) =>
      fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    );
    if (!file) throw new Error(`Cannot resolve ${specifier} from ${directory}`);
    return loadModule(file, mocks, { cache });
  };
}

module.exports = { createRefactoredModuleRequire };
