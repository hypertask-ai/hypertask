const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FOLDER = "src/lib/flags/definitions";
const OUTPUT = "index.generated.ts";
const KEYS_OUTPUT = "keys.generated.ts";
const generator = path.join(__dirname, "..", "generate-flag-index.mjs");
const registry = path.join(__dirname, "..", "..", ".github", "scripts", "feature-flag-registry.mjs");
const fresh = new Set();

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function flagIndexStamp(directory) {
  const hash = createHash("sha256").update(fs.readFileSync(generator)).update(fs.readFileSync(registry));
  const names = fs.readdirSync(directory).filter((name) => name !== OUTPUT).sort();
  for (const name of names) hash.update(`\0${name}\0`).update(fs.readFileSync(path.join(directory, name)));
  return hash.digest("hex");
}

function stampFile(directory) {
  return path.join(os.tmpdir(), `hypertask-flag-index-${sha256(fs.realpathSync(directory))}.stamp`);
}

function expectedStamp(directory) {
  const keys = path.join(directory, "..", KEYS_OUTPUT);
  const keysHash = fs.existsSync(keys) ? sha256(fs.readFileSync(keys)) : "absent";
  return `${flagIndexStamp(directory)}\n${sha256(fs.readFileSync(path.join(directory, OUTPUT)))}\n${keysHash}`;
}

function isFresh(directory) {
  try {
    return fs.readFileSync(stampFile(directory), "utf8") === expectedStamp(directory);
  } catch {
    return false;
  }
}

function recordFresh(directory) {
  const target = stampFile(directory);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, expectedStamp(directory), { flag: "wx" });
    fs.renameSync(temporary, target);
  } catch {
    fs.rmSync(temporary, { force: true });
  }
}

function ensureFlagIndex(root) {
  const directory = path.join(root, FOLDER);
  if (fresh.has(directory) || !fs.existsSync(directory)) return false;
  const stale = !isFresh(directory);
  if (stale) {
    const result = spawnSync(process.execPath, [generator, root], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`Could not generate ${FOLDER}/${OUTPUT}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
    recordFresh(directory);
  }
  fresh.add(directory);
  return stale;
}

module.exports = { ensureFlagIndex };
