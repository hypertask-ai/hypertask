const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const scriptUrl = pathToFileURL(
  path.join(root, ".github/scripts/select-tests.mjs"),
).href;

async function select(changed) {
  const { selectTests } = await import(scriptUrl);
  return selectTests(changed);
}

test("a dependency or schema change runs the whole suite", async () => {
  assert.equal(await select(["package.json"]), "ALL");
  assert.equal(await select(["prisma/schema.prisma"]), "ALL");
  assert.equal(await select(["tsconfig.json"]), "ALL");
});

const SIX_SHARED = [
  "src/lib/mcp-server/validations/comment.validation.ts",
  "src/lib/mcp-server/validations/common/task-identification.ts",
  "src/lib/mcp-server/validations/draft.validation.ts",
  "src/lib/mcp-server/validations/inbox.validation.ts",
  "src/lib/mcp-server/validations/task.validation.ts",
  "src/lib/mcp-server/validations/view.validation.ts",
];

test("six shared lib files pick their union, under half the suite, dropping nothing", async () => {
  const { discoverTestFiles } = await import(
    pathToFileURL(path.join(root, "scripts/test-inventory.mjs")).href
  );
  const { supported } = await discoverTestFiles({
    root,
    testsRoot: path.join(root, "tests"),
  });
  const selected = await select(SIX_SHARED);
  assert.notEqual(selected, "ALL");
  assert.ok(
    selected.length < supported.length / 2,
    `${selected.length} of ${supported.length} test files is not under half`,
  );
  const picked = new Set(selected);
  for (const file of SIX_SHARED) {
    const alone = await select([file]);
    if (alone === "ALL") continue;
    for (const testPath of alone) {
      assert.ok(picked.has(testPath), `${file} reaches ${testPath}, the six-file pick drops it`);
    }
  }
});

test("a workflow change selects the test that names it", async () => {
  const selected = await select([".github/workflows/ai-review-mirror.yml"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/ai-review-mirror-workflow.test.cjs"));
});

test("a workflow change runs the tests that read it", async () => {
  const selected = await select([".github/workflows/ci-tests.yml"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/ci-parallel-checks.test.cjs"));
});

test("the selector, the sharding and the scope detector run the whole suite", async () => {
  for (const file of [
    ".github/scripts/select-tests.mjs",
    ".github/scripts/shard-tests.mjs",
    ".github/scripts/shard-containers.mjs",
    ".github/scripts/ci-change-scope.cjs",
  ]) {
    assert.equal(await select([file]), "ALL", file);
  }
});

test("a workflow no test names runs only the workflow scanners, not the suite", async () => {
  const selected = await select([`.github/workflows/${"no"}${"-test-names-this-qz"}.yml`]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.length < 100, `${selected.length} test files for an unnamed workflow`);
  assert.ok(selected.includes("tests/test-inventory.test.cjs"));
});

test("a change no test references runs only the guards and source scanners", async () => {
  const unreferenced = `src/components/${"Unref"}${"erencedWidgetQqz"}.tsx`;
  const selected = await select([unreferenced]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.length < 100, `${selected.length} test files for an unreferenced file`);
});

test("a referenced source file selects the tests naming it", async () => {
  const selected = await select(["src/lib/mcp/auth.ts"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/account-token-revocation.test.cjs"));
});

test("a test importing a changed file by relative path is selected (YPER4-238)", async () => {
  const selected = await select(["src/app/api/ai/chat/stream/streamLease.ts"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/ai-chat-cancellation.test.ts"));
});

test("the import graph follows aliases, relative hops, path.join and unresolvable requires", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-graph-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put("scripts/test-inventory.mjs", fs.readFileSync(path.join(root, "scripts/test-inventory.mjs"), "utf8"));
  put(".github/scripts/select-tests.mjs", fs.readFileSync(path.join(root, ".github/scripts/select-tests.mjs"), "utf8"));
  put("src/lib/leaf.ts", "export const leaf = 1;\n");
  put("src/lib/mid.ts", 'import { leaf } from "@/lib/leaf";\nexport const mid = leaf;\n');
  put("src/lib/dir/index.ts", "export const d = 1;\n");
  put("src/lib/other.ts", "export const other = 1;\n");
  put("src/lib/orphan.ts", "export const orphan = 1;\n");
  put("tests/alias.test.cjs", 'require("../src/lib/mid");\n');
  put("tests/barrel.test.ts", 'import "../src/lib/dir";\n');
  put("tests/join.test.cjs", 'const p = require("node:path").join(__dirname, "..", "src", "lib", "other.ts");\n');
  put("tests/helper.cjs", 'require("../src/lib/leaf");\n');
  put("tests/viahelper.test.cjs", 'require("./helper.cjs");\n');
  put("tests/dynamic.test.cjs", "const name = process.env.X;\nrequire(name);\n");
  put("tests/mixed.test.cjs", 'require("./helper.cjs");\nrequire(process.env.X);\n');
  put("src/lib/loader.ts", "export const load = (n: string) => require(n);\n");
  put("tests/viaLoader.test.cjs", 'require("../src/lib/loader");\n');
  put("src/lib/shimTarget.ts", "export const t = 1;\n");
  const shim =
    "function load(file, stubs = {}) {\n" +
    "  const mod = { require: (request) => stubs[request] ?? require(request) };\n" +
    "  return mod;\n}\n";
  put("tests/shimLiteral.test.cjs", shim + 'load("src/lib/shimTarget.ts");\n');
  put("tests/shimDynamic.test.cjs", shim + "load(process.env.X);\n");
  put("tests/helpers/loadTs.cjs", "exports.loadTsModule = " + "function loadTsModule(file) { return require(file); };\n");
  put("tests/shimHelper.test.cjs", 'const { loadTsModule } = require("./helpers/loadTs.cjs");\nloadTsModule("src/lib/shimTarget.ts");\n');
  put("tests/shimHelperDynamic.test.cjs", 'const { loadTsModule } = require("./helpers/loadTs.cjs");\nloadTsModule(process.env.X);\n');
  const helperReq = 'const { loadTsModule } = require("./helpers/loadTs.cjs");\n';
  put("tests/shimRef.test.cjs", helperReq + '["src/lib/shimTarget.ts"].map(loadTsModule);\n');
  put("tests/shimAlias.test.cjs", 'const { loadTsModule: l } = require("./helpers/loadTs.cjs");\nl("src/lib/shimTarget.ts");\n');
  put("tests/shimNs.test.cjs", 'const h = require("./helpers/loadTs.cjs");\n// loadTsModule(x) in a comment is ignored\nh.loadTsModule("src/lib/shimTarget.ts");\n');
  put("tests/helpers/anon.cjs", "module.exports = (p) => require(p);\n");
  put("tests/shimAnon.test.cjs", 'require("./helpers/anon.cjs")("src/lib/shimTarget.ts");\n');
  put(
    "tests/shimNested.test.cjs",
    "function load(f) { return (r) => require(r); }\n" +
      "function run(p) { load(process.env.X); return require(p); }\n" +
      'run("src/lib/shimTarget.ts");\n',
  );
  put("tests/helpers/loadRel.cjs", "exports.loadRel = function loadRel(file) { return (r) => require(r); };\n");
  put("tests/helpers/relTarget.ts", "export const rel = 1;\n");
  const relReq = 'const { loadRel } = require("./helpers/loadRel.cjs");\n';
  put("tests/shimRel.test.cjs", relReq + 'loadRel("./relTarget.ts");\n');
  put("tests/shimRelMissing.test.cjs", relReq + 'loadRel("./nope.ts");\n');
  put("tests/gone.ts", "export const gone = 1;\n");
  put("tests/shimGone.test.cjs", relReq + 'loadRel("./gone.ts");\n');
  const loadA = "exports.loadA = function loadA(f) { return (r) => require(r); };\n";
  put("tests/helpers/a/loadA.cjs", loadA);
  put("tests/helpers/a/t.ts", "export const t = 1;\n");
  put("tests/helpers/b/h2.cjs", loadA);
  put(
    "tests/shimDirs.test.cjs",
    'const { loadA } = require("./helpers/a/loadA.cjs");\nloadA("../b/h2.cjs");\nloadA("./t.ts");\n',
  );
  put(
    "tests/shimSecond.test.cjs",
    'function load(file, name) { return require(name); }\nload("src/lib/shimTarget.ts");\n',
  );
  const arrowShim = `const load = (relPath) => {
    const code = ts.transpileModule(fs.readFileSync(relPath, "utf8"), {}).outputText;
    new Function("require", "module", "exports", code)((id) => stubs[id] ?? require(id), mod, mod.exports);
  };\n`;
  put("tests/arrowShim.test.cjs", arrowShim + 'load("src/lib/mid.ts");\n');
  put("tests/arrowDynamic.test.cjs", arrowShim + 'load(unknownPath);\n');
  put("tests/arrowMissing.test.cjs", arrowShim + 'load("src/lib/missing.ts");\n');
  put("tests/unknownPath.test.cjs", arrowShim.replace("require(id)", "require(unknownPath)") + 'load("src/lib/mid.ts");\n');
  put("tests/defaultParam.test.cjs", arrowShim.replace("const load = (relPath) =>", "function load(relPath, source = read(relPath))") + 'load("src/lib/mid.ts");\n');
  const exclusions = [".", "/", "@/", "src/", "scripts/"];
  const guarded = (prefixes) => `new Function("require", code)((id) => {
    if (${prefixes.map((p) => `!id.startsWith(${JSON.stringify(p)})`).join(" && ")}) return require(id);
    throw new Error("not a package");
  });\n`;
  put("tests/bareGuard.test.cjs", guarded(exclusions));
  for (let i = 0; i < exclusions.length; i++) {
    put(`tests/incompleteGuard${i}.test.cjs`, guarded(exclusions.filter((_, j) => i !== j)));
  }
  const forwarding = `const load = (file) => {
    function requireSource(specifier) { return require(specifier); }
    new Function("require", code)((next) => requireSource(next));
    return requireSource(path.join(root, file));
  };\n`;
  put("tests/forwarding.test.cjs", forwarding + 'load("src/lib/mid.ts");\n');
  put("tests/forwardingDynamic.test.cjs", forwarding.replace("path.join(root, file)", "unknownPath") + 'load("src/lib/mid.ts");\n');
  put("tests/noEnclosingLoader.test.cjs", 'function requireSource(id) { return require(id); }\nnew Function("require", code)((id) => requireSource(id));\n');
  put("tests/helpers/unrelated.cjs", 'function load(file) { return file; }\nload(process.env.X);\n');
  put("tests/shadowedLoader.test.cjs", shim + 'require("./helpers/unrelated.cjs");\nload("src/lib/mid.ts");\n');
  put("tests/assignedAlias.test.cjs", 'const loadTsModule = require("./helpers/loadTs.cjs").loadTsModule;\nloadTsModule(unknownPath);\n');
  put("tests/blockShadow.test.cjs", helperReq + '{ function loadTsModule(file) { return file; } }\nloadTsModule(unknownPath);\n');
  put("tests/destructuredFirst.test.cjs", 'function load({}, id) { return require(id); }\nload("src/lib/mid.ts");\n');
  put("scripts/dynamic.cjs", 'module.exports = (file) => require(file);\n');
  put("tests/scriptDynamic.test.cjs", 'require("../scripts/dynamic.cjs");\n');
  const jitiImport = 'const { createJiti } = require("jiti");\n';
  put("tests/jiti-helper.cjs", jitiImport + 'const jiti = createJiti(__filename);\nexports.load = (p) => jiti(p);\n');
  put("tests/helpers/jiti-bound.cjs", jitiImport + 'const load = createJiti(__filename);\nexports.load = load;\n');
  put("tests/helpers/jiti-target.ts", "export const target = 1;\n");
  for (const [name, helper] of [["jitiWrapped", "./jiti-helper.cjs"], ["jitiBound", "./helpers/jiti-bound.cjs"]]) {
    const direct = `require(${JSON.stringify(helper)}).load`;
    put(`tests/${name}Dynamic.test.cjs`, `${direct}(process.env.TARGET);\n`);
    put(`tests/${name}Destructured.test.cjs`, `const { load } = require(${JSON.stringify(helper)});\nload(process.env.TARGET);\n`);
    put(`tests/${name}Reference.test.cjs`, `const f = ${direct};\n`);
    put(`tests/${name}Passed.test.cjs`, `fn(${direct});\n`);
    put(`tests/${name}Literal.test.cjs`, `${direct}("../src/lib/leaf.ts");\n`);
    put(`tests/${name}Joined.test.cjs`, `${direct}(path.join("..", "src", "lib", "leaf.ts"));\n`);
    put(`tests/${name}Missing.test.cjs`, `${direct}("../src/lib/missing.ts");\n`);
  }
  put("tests/jitiComputedDynamic.test.cjs", 'require("./helpers/jiti-bound.cjs")["load"](process.env.TARGET);\n');
  put("tests/jitiMemberComputedDynamic.test.cjs", 'const h = require("./helpers/jiti-bound.cjs"); h["load"](process.env.TARGET);\n');
  put("tests/jitiHelperRelative.test.cjs", 'require("./helpers/jiti-bound.cjs").load("./jiti-target.ts");\n');
  put("tests/jitiLocalLiteral.test.cjs", jitiImport + 'const jiti = createJiti(__filename);\njiti("../src/lib/leaf.ts");\n');
  put("tests/jitiLocalDynamic.test.cjs", jitiImport + 'const jiti = createJiti(__filename);\njiti(process.env.TARGET);\n');
  put("tests/jitiChainedLiteral.test.cjs", jitiImport + 'createJiti(__filename)("../src/lib/leaf.ts");\n');
  put("tests/jitiChainedJoined.test.cjs", jitiImport + 'createJiti(__filename)(path.join(root, "src/lib/leaf.ts"));\n');
  put("tests/jitiChainedMissing.test.cjs", jitiImport + 'createJiti(__filename)("../src/lib/missing.ts");\n');
  put("tests/helpers/jiti-factory.cjs", jitiImport + 'exports.load = (file) => createJiti(__filename)(path.join(root, file));\n');
  put("tests/jitiFactoryLiteral.test.cjs", 'require("./helpers/jiti-factory.cjs").load("src/lib/leaf.ts");\n');
  put("tests/jitiFactoryDynamic.test.cjs", 'require("./helpers/jiti-factory.cjs").load(process.env.TARGET);\n');
  put("tests/jitiObjectForward.test.cjs", 'const { load } = require("./helpers/jiti-bound.cjs");\nconst helper = { load: (file) => load(file) };\nhelper.load("src/lib/leaf.ts");\n');
  put("tests/helpers/jiti-directory.cjs", jitiImport + `const directory = path.join(root, "src/lib/dir");
const load = createJiti(__filename);
const paths = () => fs.readdirSync(directory).filter((name) => name !== "index.generated.ts").sort();
exports.definitions = () => paths().map((name) => load(path.join(root, "src/lib/dir", name)));
exports.load = (relative) => path.isAbsolute(relative) ? load(relative) : load(path.join(root, relative));
`);
  put("tests/jitiDirectory.test.cjs", 'require("./helpers/jiti-directory.cjs").definitions();\n');
  put("tests/jitiGenerated.test.cjs", 'require("./helpers/jiti-directory.cjs").load("src/lib/dir/index.generated.ts");\n');
  put("tests/jitiUnboundedJoin.test.cjs", jitiImport + 'const load = createJiti(__filename);\nload(path.join(root, "src/lib/dir", target));\n');
  put("tests/jitiUnboundedMap.test.cjs", jitiImport + 'const load = createJiti(__filename);\nconst paths = () => [process.env.TARGET];\npaths().map((name) => load(path.join(root, "src/lib/dir", name)));\n');
  put("tests/jitiChained.test.cjs", jitiImport + 'createJiti(__filename)(process.env.TARGET);\n');
  put("tests/jitiAssignedChained.test.cjs", jitiImport + 'const result = createJiti(__filename)(process.env.TARGET);\n');
  put("tests/jitiShadowBinding.test.cjs", helperReq + jitiImport + '{ const loadTsModule = createJiti(__filename); loadTsModule(process.env.TARGET); }\n');
  put("tests/jitiShadowArrow.test.cjs", helperReq + jitiImport + '{ const jiti = createJiti(__filename); const loadTsModule = (p) => jiti(p); loadTsModule(process.env.TARGET); }\n');
  put("tests/jitiShadowFunction.test.cjs", helperReq + jitiImport + '{ function loadTsModule(p) { return createJiti(__filename)(p); } loadTsModule(process.env.TARGET); }\n');
  put("tests/localShadow.test.cjs", helperReq + '{ const loadTsModule = (p) => p; loadTsModule(process.env.TARGET); }\nloadTsModule("src/lib/shimTarget.ts");\n');
  put("tests/jiti-dynamic-helper.cjs", jitiImport + 'const jiti = createJiti(__filename); jiti(process.env.TARGET);\nexports.load = (p) => p;\n');
  put("tests/jitiDynamicHelper.test.cjs", 'require("./jiti-dynamic-helper.cjs").load("../src/lib/leaf.ts");\n');
  put("tests/helpers/create-view-context.cjs", fs.readFileSync(path.join(root, "tests/helpers/create-view-context.cjs"), "utf8"));
  put("tests/createViewDynamic.test.cjs", 'require("./helpers/create-view-context.cjs").load(process.env.TARGET, {});\n');
  for (const [name, factory] of [
    ["createRequireInline", 'require("node:module").createRequire'],
    ["createRequireMember", "Module.createRequire"],
    ["createRequireNamed", "createRequire"],
  ]) {
    put(`tests/helpers/${name}.cjs`, `const localRequire = ${factory}(__filename);\nexports.load = (specifier) => localRequire(specifier);\n`);
    put(`tests/${name}Dynamic.test.cjs`, `require("./helpers/${name}.cjs").load(process.env.TARGET);\n`);
    put(`tests/${name}Guard.test.cjs`, `const localRequire = ${factory}(__filename);\n` + guarded(exclusions).replace("return require(id)", "return localRequire(id)"));
    put(`tests/${name}Resolve.test.cjs`, `const requireRoot = ${factory}(__filename);\nexports.resolve = (specifier) => requireRoot.resolve(specifier);\n`);
  }
  put("tests/test-inventory.test.cjs", "// guard\n");
  put("tests/demo-smoke.test.cjs", "// guard\n");
  put("tests/file-size-limit.test.cjs", "// guard\n");
  const pick = (file) =>
    execFileSync(process.execPath, [".github/scripts/select-tests.mjs", file], { cwd: dir, encoding: "utf8" })
      .trim().split("\n");
  try {
    const leaf = pick("src/lib/leaf.ts");
    const unrelated = pick("src/lib/other.ts");
    for (const name of ["arrowShim", "defaultParam", "forwarding", "shadowedLoader", "jitiWrappedLiteral", "jitiBoundLiteral", "jitiWrappedJoined", "jitiBoundJoined", "jitiLocalLiteral", "jitiChainedLiteral", "jitiChainedJoined", "jitiFactoryLiteral", "jitiObjectForward"]) {
      assert.ok(leaf.includes(`tests/${name}.test.cjs`), `${name} follows the loaded file's transitive alias`);
      assert.ok(!unrelated.includes(`tests/${name}.test.cjs`), `${name} is not unconditional`);
    }
    const unknown = ["arrowDynamic", "arrowMissing", "unknownPath", "forwardingDynamic", "noEnclosingLoader", "assignedAlias", "blockShadow", "destructuredFirst", "scriptDynamic"];
    for (const name of ["jitiWrapped", "jitiBound"]) {
      for (const suffix of ["Dynamic", "Destructured", "Reference", "Passed", "Missing"]) unknown.push(`${name}${suffix}`);
    }
    unknown.push("jitiLocalDynamic", "jitiChained", "jitiAssignedChained", "jitiShadowBinding", "jitiShadowArrow", "jitiShadowFunction", "jitiDynamicHelper", "jitiChainedMissing", "jitiFactoryDynamic", "jitiUnboundedJoin", "jitiUnboundedMap", "jitiComputedDynamic", "jitiMemberComputedDynamic");
    unknown.push("createViewDynamic", "createRequireInlineDynamic", "createRequireMemberDynamic", "createRequireNamedDynamic");
    for (let i = 0; i < exclusions.length; i++) unknown.push(`incompleteGuard${i}`);
    const widened = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { reaches } from "./.github/scripts/select-tests.mjs";
       console.log(JSON.stringify(${JSON.stringify(unknown)}.map(n => reaches("tests/" + n + ".test.cjs", []) === null)));`,
      "static-fixture",
    ], { cwd: dir, encoding: "utf8" }));
    assert.deepEqual(widened, unknown.map(() => true), "unvalidated paths must remain untraceable");
    for (const name of ["jitiDirectory", "jitiGenerated"]) {
      assert.ok(!unrelated.includes(`tests/${name}.test.cjs`), `${name} is directory-bound`);
      assert.ok(pick("src/lib/dir/index.generated.ts").includes(`tests/${name}.test.cjs`), `${name} selects generated directory entries`);
      const added = pick("src/lib/dir/new-flag.ts");
      assert.ok(added[0] === "ALL" || added.includes(`tests/${name}.test.cjs`), `${name} selects new directory entries`);
    }
    for (const name of ["createRequireInline", "createRequireMember", "createRequireNamed"]) {
      for (const suffix of ["Guard", "Resolve"]) {
        assert.ok(!unrelated.includes(`tests/${name}${suffix}.test.cjs`), `${name}${suffix} does not load unknown files`);
      }
    }
    assert.ok(!unrelated.includes("tests/bareGuard.test.cjs"), "a complete bare-package guard is traceable");
    assert.ok(!unrelated.includes("tests/localShadow.test.cjs"), "a harmless local shadow is not a loader");
    assert.ok(!unrelated.includes("tests/jitiHelperRelative.test.cjs"), "a helper-relative jiti literal is not unconditional");
    assert.ok(pick("tests/helpers/jiti-target.ts").includes("tests/jitiHelperRelative.test.cjs"), "a direct call traces the helper's directory");
    assert.ok(leaf.includes("tests/alias.test.cjs"), "alias + relative hop");
    assert.ok(leaf.includes("tests/viahelper.test.cjs"), "through a test helper");
    assert.ok(!leaf.includes("tests/dynamic.test.cjs"), "an unresolvable require with no static link is not run for every change");
    assert.ok(leaf.includes("tests/mixed.test.cjs"), "static helper plus dynamic require");
    assert.ok(!leaf.includes("tests/viaLoader.test.cjs"), "a dynamic require in src does not link the test to unrelated files");
    assert.ok(!leaf.includes("tests/join.test.cjs"), "unrelated test is skipped");
    const viaShim = pick("src/lib/shimTarget.ts");
    assert.ok(viaShim.includes("tests/shimLiteral.test.cjs"), "literal loader path is traced");
    assert.ok(viaShim.includes("tests/shimHelper.test.cjs"), "loader in a test helper is traced");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimLiteral.test.cjs"), "shim test is not always-selected");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimHelper.test.cjs"), "helper shim test is not always-selected");
    const otherPick = pick("src/lib/other.ts");
    assert.ok(!otherPick.includes("tests/shimSecond.test.cjs"), "require of a non-first parameter is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimGone.test.cjs"), "deleted-target test is traced, not always-selected");
    assert.ok(pick("tests/helpers/gone.ts").includes("tests/shimGone.test.cjs"), "deleted helper-relative target selects the test");
    assert.ok(pick("tests/helpers/b/t.ts").includes("tests/shimDirs.test.cjs"), "late loader dir re-validates earlier calls");
    assert.ok(!otherPick.includes("tests/shimAnon.test.cjs"), "anonymous exported loader is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimNested.test.cjs"), "unknown nested loader call is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimRelMissing.test.cjs"), "literal that resolves nowhere is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimRel.test.cjs"), "helper-relative literal is traced, not always-selected");
    assert.ok(pick("tests/helpers/relTarget.ts").includes("tests/shimRel.test.cjs"), "literal resolved from the helper dir");
    assert.ok(!otherPick.includes("tests/shimRef.test.cjs"), "loader passed by reference is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimAlias.test.cjs"), "destructured loader alias is untraceable, not always-selected");
    assert.ok(viaShim.includes("tests/shimNs.test.cjs"), "namespace call h.loader('lit') is traced");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimNs.test.cjs"), "namespace call is not always-selected");
    assert.ok(!otherPick.includes("tests/shimDynamic.test.cjs"), "loader with non-literal path is untraceable, not always-selected");
    assert.ok(!otherPick.includes("tests/shimHelperDynamic.test.cjs"), "helper loader with non-literal path is untraceable, not always-selected");
    assert.ok(pick("src/lib/dir/index.ts").includes("tests/barrel.test.ts"), "directory index");
    assert.ok(pick("src/lib/other.ts").includes("tests/join.test.cjs"), "path.join with __dirname");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("shared route helpers still select their route's test hosts", async () => {
  const cases = [
    ["src/lib/api/task-writes/route.ts", "tests/agent-actor-archive.test.cjs"],
    ["src/lib/mcp/tasks/updateTask.ts", "tests/htpr-6927-update-pipeline.test.cjs"],
    ["src/lib/slack/actions.ts", "tests/slack-app-actions.test.cjs"],
    ["src/pages/api/comments/updateSeen.ts", "tests/htpr-6992-route-contract.test.cjs"],
    ["src/lib/mcp/operations/comments/operation.ts", "tests/htpr-8376-comment-field-validation.test.cjs"],
    ["src/lib/mcp/operations/comments/operation.ts", "tests/htpr-8377-activity-newest-first.test.cjs"],
  ];
  for (const [route, host] of cases) {
    const selected = await select([route]);
    assert.notEqual(selected, "ALL");
    assert.ok(selected.includes(host), `${route} must select ${host}`);
  }
});

test("unrelated changes share fewer than 500 unconditional test files", async () => {
  const smoke = await select(["src/lib/productionSmoke/coreActions.ts"]);
  const trash = await select(["src/utils/controllers/trash/getByProjectId.ts"]);
  assert.notEqual(smoke, "ALL");
  assert.notEqual(trash, "ALL");
  const intersection = smoke.filter((file) => trash.includes(file));
  assert.ok(intersection.length < 500, `${intersection.length} shared test files exceeds 500`);
});

test("a flag definition change selects the flag registry tests, not every module-loader host", async () => {
  const changed = "src/lib/flags/definitions/htpr-8090-assignee-inbox.ts";
  const selected = await select([changed]);
  assert.notEqual(selected, "ALL");
  for (const registry of ["tests/feature-flags.test.cjs", "tests/feature-flags-files.test.cjs"]) {
    assert.ok(selected.includes(registry), `${registry} scans every definition`);
  }
  assert.ok(!selected.includes("tests/feature-flags-htpr-8260.test.cjs"), "another flag's test does not load this definition");
});

test("nested suites are discoverable, not just the flat tests dir", async () => {
  const selected = await select([
    "tests/security/getCount.test.ts",
    "src/lib/mcp/auth.ts",
  ]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/security/getCount.test.ts"));
});

test("a file referenced only by name, not by path, does not run the full suite", async () => {
  const named = `src/lib/${"task-write"}${"-lock.ts"}`;
  assert.notEqual(await select([named]), "ALL");
});

test("a deleted test path never reaches the runner", async () => {
  const selected = await select([
    "tests/deleted-suite-qqz.test.cjs",
    "src/lib/mcp/auth.ts",
  ]);
  assert.notEqual(selected, "ALL");
  assert.ok(!selected.includes("tests/deleted-suite-qqz.test.cjs"));
});

test("an unreferenced file alongside a changed test runs that test, not the suite", async () => {
  const unreferenced = `src/components/${"Unref"}${"erencedWidgetQqz"}.tsx`;
  const selected = await select(["tests/agent-slug.test.cjs", unreferenced]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/agent-slug.test.cjs"));
});

test("a changed test file is always run", async () => {
  const selected = await select(["tests/agent-slug.test.cjs"]);
  assert.ok(Array.isArray(selected));
  assert.ok(selected.includes("tests/agent-slug.test.cjs"));
});

test("a changed test file also runs the files that compile its source (HYCI-69)", async () => {
  const selected = await select(["tests/htpr-6478-regressions.test.cjs"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/htpr-6478-regressions.test.cjs"));
  const host = "tests/htpr-6478-regression-runner.test.cjs";
  assert.ok(selected.includes(host), `${host} loads the changed fixture`);
});

test("a shared test fixture run, not compiled, still runs every file that loads it (HYCI-68)", async () => {
  const fixture = "tests/helpers/compose-task-palette-fixture.cjs";
  const selected = await select([fixture]);
  assert.notEqual(selected, "ALL");
  const hosts = [
    "tests/compose-task-palette.test.cjs",
    "tests/compose-task-palette-writer.test.cjs",
    "tests/htpr-6891-phone-task-writer-sheet.test.cjs",
    "tests/htpr-7305-board-from-text.test.cjs",
    "tests/htpr-7306-ctrlj-footer-one-line.test.cjs",
    "tests/htpr-7307-ctrlj-footer-clickable.test.cjs",
    "tests/htpr-7652-ctrlj-enter-queue.test.cjs",
    "tests/htpr-7656-ctrlj-skill-menu.test.cjs",
    "tests/htpr-7675-ctrlj-enter-before-text-renders.test.cjs",
  ];
  for (const host of hosts) assert.ok(selected.includes(host), `${host} requires the changed fixture`);
});

test("selection always includes the cheap runner and demo guards", async () => {
  const selected = await select(["tests/agent-slug.test.cjs"]);
  assert.ok(selected.includes("tests/test-inventory.test.cjs"));
  assert.ok(selected.includes("tests/demo-smoke.test.cjs"));
});

test("selected paths are committed test files the runner accepts", async () => {
  const fs = require("node:fs");
  const selected = await select(["tests/agent-slug.test.cjs"]);
  for (const file of selected) {
    assert.match(file, /^tests\/[A-Za-z0-9._/-]+\.test\.(cjs|ts)$/);
    assert.ok(fs.existsSync(path.join(root, file)), `${file} does not exist`);
  }
});

test("importing a barrel does not select every file under that directory", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-barrel-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put("scripts/test-inventory.mjs", fs.readFileSync(path.join(root, "scripts/test-inventory.mjs"), "utf8"));
  put(".github/scripts/select-tests.mjs", fs.readFileSync(path.join(root, ".github/scripts/select-tests.mjs"), "utf8"));
  put("src/utils/index.ts", "export const base = 1;\n");
  put("src/utils/leaf.ts", "export const leaf = 1;\n");
  put("src/lib/usesBarrel.ts", 'import { base } from "@/utils";\nexport const uses = base;\n');
  put("tests/barrel-importer.test.cjs", 'require("../src/lib/usesBarrel.ts");\n');
  put("tests/leaf-importer.test.cjs", 'require("../src/utils/leaf.ts");\n');
  put("tests/scan-utils.test.cjs", 'require("node:fs").readdirSync("src/utils");\n');
  put("tests/prefix-utils.test.cjs", "const name = process.env.X;\nconst p = `src/utils/${name}`;\n");
  put("tests/copy-utils.test.cjs", 'require("node:fs").cpSync("src/utils", "dest", { recursive: true });\n');
  put("tests/join-utils.test.cjs", 'require("node:path").join("src", "utils");\n');
  put("tests/require-barrel.test.cjs", 'require("../src/utils");\n');
  put("tests/side-effect-barrel.test.cjs", 'import "../src/utils";\n');
  const pick = (file) =>
    execFileSync(process.execPath, [".github/scripts/select-tests.mjs", file], { cwd: dir, encoding: "utf8" })
      .trim()
      .split("\n");
  try {
    const leaf = pick("src/utils/leaf.ts");
    assert.ok(leaf.includes("tests/leaf-importer.test.cjs"), "the test that imports the leaf still runs");
    assert.ok(leaf.includes("tests/scan-utils.test.cjs"), "a directory walk still runs");
    assert.ok(leaf.includes("tests/prefix-utils.test.cjs"), "a dynamic path prefix still runs");
    assert.ok(!leaf.includes("tests/barrel-importer.test.cjs"), "import \"@/utils\" is not every file under src/utils");
    assert.ok(!leaf.includes("tests/require-barrel.test.cjs"), "require(\"../src/utils\") is that module");
    assert.ok(!leaf.includes("tests/side-effect-barrel.test.cjs"), "import \"../src/utils\" is that module");
    assert.ok(leaf.includes("tests/copy-utils.test.cjs"), "cpSync of the directory still runs");
    assert.ok(leaf.includes("tests/join-utils.test.cjs"), "path.join of the directory still runs");
    const index = pick("src/utils/index.ts");
    assert.ok(index.includes("tests/barrel-importer.test.cjs"), "the barrel file itself still selects its importer");
    assert.ok(index.includes("tests/require-barrel.test.cjs"), "require of the barrel still selects its test");
    assert.ok(index.includes("tests/copy-utils.test.cjs"), "copying the directory still runs for the barrel file");
    assert.notEqual(leaf.join("\n"), "ALL");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a pick that covers most of the suite runs the whole suite", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-wide-pick-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put("scripts/test-inventory.mjs", fs.readFileSync(path.join(root, "scripts/test-inventory.mjs"), "utf8"));
  put(".github/scripts/select-tests.mjs", fs.readFileSync(path.join(root, ".github/scripts/select-tests.mjs"), "utf8"));
  put("src/lib/core.ts", "export const core = 1;\n");
  put("src/lib/leaf.ts", "export const leaf = 1;\n");
  for (let i = 0; i < 10; i++) put(`tests/reaches-core-${i}.test.cjs`, 'require("../src/lib/core.ts");\n');
  put("tests/reaches-leaf.test.cjs", 'require("../src/lib/leaf.ts");\n');
  const pick = (file) =>
    execFileSync(process.execPath, [".github/scripts/select-tests.mjs", file], { cwd: dir, encoding: "utf8" })
      .trim();
  try {
    assert.equal(pick("src/lib/core.ts"), "ALL");
    const leaf = pick("src/lib/leaf.ts").split("\n");
    assert.ok(leaf.includes("tests/reaches-leaf.test.cjs"), "a narrow pick still runs the test that reaches it");
    assert.ok(!leaf.includes("tests/reaches-core-0.test.cjs"), "a narrow pick is not widened");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a verifier PR with its own new tests selects the verifier tests, not the suite (HTPR-9849)", async () => {
  const { discoverTestFiles } = await import(
    pathToFileURL(path.join(root, "scripts/test-inventory.mjs")).href
  );
  const { supported } = await discoverTestFiles({ root, testsRoot: path.join(root, "tests") });
  const selected = await select([
    ".github/workflows/pstack-verifier.yml",
    "scripts/lib/pstack-video.cjs",
    "scripts/pstack-verifier-drive.mjs",
    "scripts/pstack-verifier.mjs",
    "tests/htpr-9665-verifier-video.test.cjs",
    "tests/pstack-verifier-workflow.test.cjs",
  ]);
  assert.notEqual(selected, "ALL");
  for (const host of ["tests/htpr-9665-verifier-video.test.cjs", "tests/pstack-verifier-workflow.test.cjs", "tests/pstack-verifier.test.cjs"]) {
    assert.ok(selected.includes(host), `${host} covers the verifier`);
  }
  assert.ok(selected.length < supported.length / 10, `${selected.length} of ${supported.length} test files`);
});

test("a docs-only change runs the docs tests, not the suite (HTPR-9849)", async () => {
  const selected = await select([".claude/skills/verify-qa/reference/feature-map/cli-install.md"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.length < 100, `${selected.length} test files for one markdown file`);
});

test("small PRs select only the tests connected to what they touch (HTPR-9849)", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-narrow-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put("scripts/test-inventory.mjs", fs.readFileSync(path.join(root, "scripts/test-inventory.mjs"), "utf8"));
  put(".github/scripts/select-tests.mjs", fs.readFileSync(path.join(root, ".github/scripts/select-tests.mjs"), "utf8"));
  for (const guard of ["test-inventory", "demo-smoke", "file-size-limit"]) put(`tests/${guard}.test.cjs`, "// guard\n");
  put("src/lib/deep.ts", "export const deep = 1;\n");
  put("src/lib/page.tsx", 'import { deep } from "@/lib/deep";\nexport const page = deep;\n');
  put("src/lib/flags/index.ts", "export const isFeatureEnabled = async () => false;\n");
  put("src/lib/flags/definitions/a.ts", "export default { key: \"a\" };\n");
  put("src/lib/dir/entry.ts", "export const entry = 1;\n");
  put("src/lib/listed.ts", "export const listed = 1;\n");
  put("src/lib/new-feature.ts", "export const fresh = 1;\n");
  put(".github/scripts/registry.mjs", "export const registry = 1;\n");
  put(".github/workflows/deploy.yml", "name: deploy\n");
  put("tests/helpers/source-map.cjs", 'const fs = require("node:fs");\nexports.read = (file) => fs.readFileSync(file, "utf8");\nexports.files = ["src/lib/page.tsx"];\n');
  put("tests/reads-source.test.cjs", 'require("./helpers/source-map.cjs");\n');
  put("tests/helpers/walker.cjs", 'const fs = require("node:fs");\nconst path = require("node:path");\nconst registry = path.join(__dirname, "..", "..", ".github", "scripts", "registry.mjs");\nexports.entries = () => fs.readdirSync(path.join(__dirname, "..", "..", "src/lib/dir"));\n');
  put("tests/walks-direct.test.cjs", 'require("./helpers/walker.cjs").entries();\n');
  put("tests/helpers/outer.cjs", 'require("./walker.cjs");\n');
  put("tests/walks-secondhand.test.cjs", 'require("./helpers/outer.cjs");\n');
  put("tests/stubs-flags.test.cjs", 'const stubs = { "@/lib/flags": { isFeatureEnabled: async () => true } };\n');
  put("tests/helpers/self-dir.cjs", 'exports.isRelative = (p) => p.startsWith("./");\n');
  put("tests/helpers/sibling.cjs", "exports.sibling = 1;\n");
  put("tests/self-dir.test.cjs", 'require("./helpers/self-dir.cjs");\n');
  put("tests/imports-deleted.test.cjs", 'require("../src/lib/removed");\n');
  put("tests/fixtures/routes.json", '{ "src/lib/listed.ts": 200 }\n');
  put("tests/json-routes.test.cjs", 'const path = require("node:path");\nconst routes = require("node:fs").readFileSync(path.join(__dirname, "fixtures/routes.json"), "utf8");\nfor (const file of Object.keys(JSON.parse(routes))) require(path.join(__dirname, "..", file));\n');
  put("tests/untraceable-linked.test.cjs", 'require("../src/lib/page.tsx");\nrequire(process.env.X);\n');
  put("tests/untraceable-unlinked.test.cjs", "require(process.env.X);\n");
  put("tests/imports-entry.test.cjs", 'require("../src/lib/dir/entry.ts");\n');
  put("tests/imports-flag.test.cjs", 'require("../src/lib/flags/definitions/a.ts");\n');
  put("tests/imports-sibling.test.cjs", 'require("./helpers/sibling.cjs");\n');
  put("tests/new-feature.test.cjs", 'require("../src/lib/new-feature.ts");\n');
  const pick = (...files) => {
    const out = execFileSync(process.execPath, [".github/scripts/select-tests.mjs", ...files], { cwd: dir, encoding: "utf8" }).trim();
    return out === "ALL" ? "ALL" : out.split("\n");
  };
  const guards = ["tests/demo-smoke.test.cjs", "tests/file-size-limit.test.cjs", "tests/test-inventory.test.cjs"];
  try {
    const deep = pick("src/lib/deep.ts");
    assert.ok(!deep.includes("tests/reads-source.test.cjs"), "a source read as text is not a module import");
    assert.ok(deep.includes("tests/untraceable-linked.test.cjs"), "an untraceable test still follows its static imports");
    assert.ok(!deep.includes("tests/untraceable-unlinked.test.cjs"), "an untraceable test with no link is not run for every change");
    assert.ok(pick("src/lib/page.tsx").includes("tests/reads-source.test.cjs"), "the source it reads still selects it");
    assert.deepEqual(pick(".github/workflows/deploy.yml"), guards, "a path.join segment is not a scan of .github");
    const entry = pick("src/lib/dir/entry.ts");
    assert.ok(entry.includes("tests/walks-direct.test.cjs"), "a helper the test calls still scans its directory");
    assert.ok(!entry.includes("tests/walks-secondhand.test.cjs"), "a scan two helpers away is not this test's dependency");
    const flag = pick("src/lib/flags/definitions/a.ts");
    assert.ok(!flag.includes("tests/stubs-flags.test.cjs"), "a stub key is a module name, not a directory");
    assert.ok(pick("src/lib/flags/index.ts").includes("tests/stubs-flags.test.cjs"), "the stubbed module itself still selects it");
    assert.ok(!pick("tests/helpers/sibling.cjs").includes("tests/self-dir.test.cjs"), "a \"./\" literal is not the helper's directory");
    assert.ok(pick("src/lib/removed.ts").includes("tests/imports-deleted.test.cjs"), "a deleted import still selects its importer");
    assert.ok(pick("src/lib/listed.ts").includes("tests/json-routes.test.cjs"), "paths listed in a JSON fixture are followed");
    const fresh = pick("src/lib/new-feature.ts", "tests/new-feature.test.cjs");
    assert.notEqual(fresh, "ALL", "a new file covered by its new test does not run the suite");
    assert.ok(fresh.includes("tests/new-feature.test.cjs"));
    assert.deepEqual(pick("docs/notes.md"), guards, "a file no test reaches runs only the guards");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
