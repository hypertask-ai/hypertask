const { existsSync, readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { homedir } = require("node:os");
const path = require("node:path");
const { CliError } = require("./context.cjs");

const defaultRepoRoot = path.resolve(__dirname, "../../../../..");
const defaultSystemRoots = ["/usr/local/lib/node_modules", "/usr/lib/node_modules"];

function managedRuntime(env, home) {
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local/share"), "ht-verify/runtime");
}

function mainCheckout(repoRoot) {
  try {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(path.join(repoRoot, ".git"), "utf8"));
    if (!pointer) return null;
    const gitdir = path.resolve(repoRoot, pointer[1].trim());
    const worktrees = path.dirname(gitdir);
    if (path.basename(worktrees) !== "worktrees") return null;
    return path.dirname(path.dirname(worktrees));
  } catch {
    return null;
  }
}

function npmPrefix(env, home) {
  const configured = env.NPM_CONFIG_PREFIX || env.npm_config_prefix;
  if (configured) return configured;
  try {
    const match = /^\s*prefix\s*=\s*(.+)$/m.exec(readFileSync(path.join(home, ".npmrc"), "utf8"));
    return match ? match[1].trim().replace(/^~(?=$|\/)/, home) : null;
  } catch {
    return null;
  }
}

function modulesDir(dir) {
  return path.basename(dir) === "node_modules" ? dir : path.join(dir, "node_modules");
}

function playwrightCandidates({ env = process.env, repoRoot = defaultRepoRoot, home = homedir(), systemRoots = defaultSystemRoots } = {}) {
  const prefix = npmPrefix(env, home);
  const main = mainCheckout(repoRoot);
  return [
    ...(env.NODE_PATH || "").split(path.delimiter).filter(Boolean).map((dir) => ({ source: "NODE_PATH", dir: path.resolve(dir) })),
    { source: "checkout", dir: modulesDir(repoRoot) },
    ...(main && main !== repoRoot ? [{ source: "main checkout", dir: modulesDir(main) }] : []),
    { source: "managed runtime", dir: modulesDir(managedRuntime(env, home)) },
    ...(prefix ? [{ source: "npm global", dir: path.join(prefix, "lib/node_modules") }] : []),
    { source: "npm global", dir: path.join(home, ".npm-global/lib/node_modules") },
    ...systemRoots.map((dir) => ({ source: "npm global", dir })),
  ].filter((candidate, index, all) => all.findIndex((other) => other.dir === candidate.dir) === index);
}

function wantedRange(repoRoot) {
  try {
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const range = manifest.devDependencies?.["@playwright/test"] || manifest.dependencies?.playwright;
    return range ? `playwright@${range}` : "playwright";
  } catch {
    return "playwright";
  }
}

function explicitPackage(value) {
  const dir = path.resolve(value);
  if (existsSync(path.join(dir, "package.json")) && path.basename(dir) === "playwright") return dir;
  return path.join(modulesDir(dir), "playwright");
}

function installCommand(env, home, repoRoot) {
  const runtime = managedRuntime(env, home);
  return `npm install --prefix ${runtime} ${wantedRange(repoRoot)} && ${path.join(runtime, "node_modules/.bin/playwright")} install chromium`;
}

function resolvePlaywright(options = {}) {
  const env = options.env || process.env;
  const repoRoot = options.repoRoot || defaultRepoRoot;
  const home = options.home || homedir();
  const install = installCommand(env, home, repoRoot);
  if (env.HT_VERIFY_PLAYWRIGHT_PATH) {
    const dir = explicitPackage(env.HT_VERIFY_PLAYWRIGHT_PATH);
    if (existsSync(path.join(dir, "package.json"))) return { source: "HT_VERIFY_PLAYWRIGHT_PATH", path: dir, tried: [dir] };
    throw new CliError(`HT_VERIFY_PLAYWRIGHT_PATH has no Playwright package: ${dir}`, {
      code: "not-ready",
      exit: 2,
      next: `Point HT_VERIFY_PLAYWRIGHT_PATH at a folder holding node_modules/playwright, or unset it and run ${install}.`,
      data: { tried: [dir] },
    });
  }
  const tried = [];
  for (const candidate of playwrightCandidates({ env, repoRoot, home, systemRoots: options.systemRoots })) {
    const dir = path.join(candidate.dir, "playwright");
    tried.push(dir);
    if (existsSync(path.join(dir, "package.json"))) return { source: candidate.source, path: dir, tried };
  }
  throw new CliError("Playwright is not installed for the QA browser", {
    code: "not-ready",
    exit: 2,
    next: `Run ${install} once (outside the app repo), or set HT_VERIFY_PLAYWRIGHT_PATH to a folder holding node_modules/playwright. Searched: ${tried.join(", ")}.`,
    data: { tried },
  });
}

function loadPlaywright(options = {}) {
  const resolved = options.path ? { path: options.path } : resolvePlaywright(options);
  return createRequire(path.join(resolved.path, "package.json"))(resolved.path);
}

function chromiumLaunchOptions(chromium, base = {}) {
  const configured = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (configured) return { ...base, executablePath: configured };
  const bundled = chromium.executablePath?.();
  if (!bundled || existsSync(bundled)) return base;
  const executablePath = ["/usr/bin/google-chrome", "/usr/bin/chromium"].find((candidate) => existsSync(candidate));
  return executablePath ? { ...base, executablePath } : base;
}

module.exports = { chromiumLaunchOptions, installCommand, loadPlaywright, managedRuntime, playwrightCandidates, resolvePlaywright };
