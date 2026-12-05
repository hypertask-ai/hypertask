const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("store UI types never become runtime component imports", () => {
  const file = "src/store/index.ts";
  const source = read(file);
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = parsed.statements.filter(ts.isImportDeclaration);
  for (const [symbol, module] of [
    ["ICommandList", "@/components/Modals/commands/HTC/HTCTypes"],
    ["DisplayDate", "@/components/Modals/RemindMe/RemindMeComponent"],
    ["Tgroup", "@/components/sidebars/leftSidebar"],
  ]) {
    const declaration = imports.find((entry) => entry.moduleSpecifier.text === module);
    assert.ok(declaration, symbol);
    assert.equal(declaration.importClause.isTypeOnly, true, symbol);
    assert.ok(declaration.importClause.namedBindings.elements.some((entry) => entry.name.text === symbol), symbol);
  }
  const runtimeModules = parsed.statements
    .filter((entry) => (ts.isImportDeclaration(entry) || ts.isExportDeclaration(entry)) && entry.moduleSpecifier)
    .filter((entry) => !(ts.isImportDeclaration(entry) ? entry.importClause?.isTypeOnly : entry.isTypeOnly))
    .map((entry) => entry.moduleSpecifier.text);
  assert.equal(runtimeModules.some((module) => /RemindMeComponent|leftSidebar|HTCTypes/.test(module)), false);
  const enums = imports.find((entry) => entry.moduleSpecifier.text === "@/models/enums");
  assert.equal(enums.importClause.isTypeOnly, false);
  assert.ok(enums.importClause.namedBindings.elements.some((entry) => entry.name.text === "CommandMode" && !entry.isTypeOnly));
});

test("generated client keys are complete string literals without definition imports", async () => {
  const { generateFlagIndex } = await import("../scripts/generate-flag-index.mjs");
  const { FLAG_DEFINITIONS_DIRECTORY, parseFlagFiles } = await import("../.github/scripts/feature-flag-registry.mjs");
  generateFlagIndex(root);
  const files = fs.readdirSync(path.join(root, FLAG_DEFINITIONS_DIRECTORY))
    .filter((name) => name !== "index.generated.ts").sort()
    .map((name) => FLAG_DEFINITIONS_DIRECTORY + name);
  const rows = parseFlagFiles(files, read);
  assert.ok(rows.length > 0);
  const source = read("src/lib/flags/keys.generated.ts");
  assert.doesNotMatch(source, /\bimport\b/);
  const barrel = read("src/lib/flags/keys.ts");
  assert.match(barrel, /export \* from "\.\/keys\.generated";/);
  assert.doesNotMatch(barrel, /index\.generated|FLAG_DEFINITIONS/);
  assert.deepEqual(source.trimEnd().split("\n"), rows.map(({ identifier, definition }) =>
    `export const ${identifier} = ${JSON.stringify(definition.key)} as const;`));
  assert.deepEqual({ ...loadModule("src/lib/flags/keys.generated.ts") }, Object.fromEntries(rows.map(({ identifier, definition }) => [identifier, definition.key])));
  const output = path.join(root, "src/lib/flags/keys.generated.ts");
  const before = fs.statSync(output).mtimeMs;
  generateFlagIndex(root);
  assert.equal(fs.statSync(output).mtimeMs, before);
});

test("a read-only checkout without client keys still builds from an up-to-date flag index", async (t) => {
  const { generateFlagIndex } = await import("../scripts/generate-flag-index.mjs");
  const { ensureFlagIndex } = require("../scripts/lib/flag-index.cjs");
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9918-"));
  const flags = path.join(checkout, "src/lib/flags");
  const definitions = path.join(flags, "definitions");
  t.after(() => {
    for (const directory of [flags, definitions]) fs.chmodSync(directory, 0o755);
    fs.rmSync(checkout, { recursive: true, force: true });
  });
  fs.mkdirSync(definitions, { recursive: true });
  const writeFlag = (key, identifier) => fs.writeFileSync(path.join(definitions, `${key}.ts`),
    `export const ${identifier} = "${key}";\nexport default { key: ${identifier}, shippedOn: "2026-12-01", description: "Fixture" } as const;\n`);
  writeFlag("htpr-1-first", "FIRST_FLAG");
  generateFlagIndex(checkout);
  const keys = path.join(flags, "keys.generated.ts");
  const index = path.join(definitions, "index.generated.ts");
  const before = fs.readFileSync(index, "utf8");
  fs.unlinkSync(keys);
  for (const directory of [definitions, flags]) fs.chmodSync(directory, 0o555);

  generateFlagIndex(checkout);
  assert.equal(ensureFlagIndex(checkout), true);

  assert.equal(fs.existsSync(keys), false);
  assert.equal(fs.readFileSync(index, "utf8"), before);
  assert.deepEqual(fs.readdirSync(flags).filter((name) => name.endsWith(".tmp")), []);
  fs.chmodSync(definitions, 0o755);
  writeFlag("htpr-2-second", "SECOND_FLAG");
  fs.chmodSync(definitions, 0o555);
  assert.throws(() => generateFlagIndex(checkout), { code: "EACCES" });
});
