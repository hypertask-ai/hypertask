const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const FOLDER = "src/lib/flags/definitions";
const OUTPUT = "index.generated.ts";
const generator = path.join(__dirname, "..", "generate-flag-index.mjs");
const registry = path.join(__dirname, "..", "..", ".github", "scripts", "feature-flag-registry.mjs");
const fresh = new Set();

function flagSourceNames(directory) {
  return fs.readdirSync(directory).filter((name) => name !== OUTPUT).sort();
}

function flagIndexStamp(directory) {
  const hash = createHash("sha256").update(fs.readFileSync(generator)).update(fs.readFileSync(registry));
  for (const name of flagSourceNames(directory)) hash.update(`\0${name}\0`).update(fs.readFileSync(path.join(directory, name)));
  return `// Sources: sha256-${hash.digest("hex")}`;
}

function isFresh(directory) {
  try {
    return fs.readFileSync(path.join(directory, OUTPUT), "utf8").split("\n")[1] === flagIndexStamp(directory);
  } catch {
    return false;
  }
}

function ensureFlagIndex(root) {
  const directory = path.join(root, FOLDER);
  if (fresh.has(directory) || !fs.existsSync(directory)) return false;
  const stale = !isFresh(directory);
  if (stale) {
    const result = spawnSync(process.execPath, [generator, root], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`Could not generate ${FOLDER}/${OUTPUT}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
  }
  fresh.add(directory);
  return stale;
}

module.exports = { ensureFlagIndex, flagIndexStamp, flagSourceNames };
