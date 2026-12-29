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
  assert.equal(await select(["next.config.mjs"]), "ALL");
  assert.equal(await select(["scripts/run-tests.mjs"]), "ALL");
  assert.equal(await select(["scripts/test-inventory.mjs"]), "ALL");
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
  const selected = await select([".github/workflows/outside-pr-guard.yml"]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/outside-pr-guard-workflow.test.cjs"));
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

test("unreferenced isolated workflows and scripts do not widen to the suite", async () => {
  for (const file of [`.github/workflows/${"no"}${"-test-names-this-qz"}.yml`, `scripts/${"unreferenced"}${"-qz"}.mjs`]) {
    const selected = await select([file]);
    assert.notEqual(selected, "ALL");
    for (const guard of ["tests/demo-smoke.test.cjs", "tests/file-size-limit.test.cjs", "tests/test-inventory.test.cjs"]) {
      assert.ok(selected.includes(guard));
    }
    assert.ok(selected.length < 100, `${file} selects ${selected.length} tests`);
  }
});

test("the verifier PR selects its referencing tests even when those tests also changed", async () => {
  const sources = [
    ".github/workflows/pstack-verifier.yml",
    "scripts/lib/pstack-video.cjs",
    "scripts/pstack-verifier-drive.mjs",
    "scripts/pstack-verifier.mjs",
  ];
  for (const changed of [...sources.map((file) => [file]), [
    ...sources,
    "tests/htpr-9665-verifier-video.test.cjs",
    "tests/pstack-verifier-workflow.test.cjs",
  ]]) {
    const selected = await select(changed);
    assert.notEqual(selected, "ALL");
    assert.ok(selected.includes("tests/pstack-verifier-workflow.test.cjs"));
    if (!changed.includes("scripts/pstack-verifier-drive.mjs") || changed.length > 1) {
      assert.ok(selected.includes("tests/htpr-9665-verifier-video.test.cjs"));
    }
    assert.ok(selected.length < 100, `${changed.join(", ")} selects ${selected.length} tests`);
    assert.ok(!selected.includes("tests/account-token-revocation.test.cjs"));
  }
});

test("a change no test references falls back to the whole suite", async () => {
  const unreferenced = `src/components/${"Unref"}${"erencedWidgetQqz"}.tsx`;
  assert.equal(await select([unreferenced]), "ALL");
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

test("the import graph keeps known paths without widening opaque requires", () => {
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
  put("src/lib/mentions.ts", 'export const example = "src/lib/leaf.ts";\n');
  put("tests/mentions.test.cjs", 'require("../src/lib/mentions.ts");\n');
  put("scripts/read-leaf.cjs", 'require("node:fs").readFileSync("src/lib/leaf.ts", "utf8");\n');
  put("tests/read-leaf.test.cjs", 'require("../scripts/read-leaf.cjs");\n');
  put("scripts/isolated.mjs", "export const isolated = 1;\n");
  put(".github/workflows/isolated.yml", "name: isolated\n");
  put("tests/isolated.test.cjs", 'require("node:fs").readFileSync(".github/workflows/isolated.yml");\nimport("../scripts/isolated.mjs");\n');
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
  const pick = (...files) =>
    execFileSync(process.execPath, [".github/scripts/select-tests.mjs", ...files], { cwd: dir, encoding: "utf8" })
      .trim().split("\n");
  try {
    const leaf = pick("src/lib/leaf.ts");
    const unrelated = pick("src/lib/other.ts");
    assert.ok(!leaf.includes("tests/mentions.test.cjs"), "an example path in source is not a dependency");
    assert.ok(leaf.includes("tests/read-leaf.test.cjs"), "a script's explicit file read remains reachable");
    assert.deepEqual(pick("scripts/isolated.mjs", ".github/workflows/isolated.yml", "tests/isolated.test.cjs"), [
      "tests/demo-smoke.test.cjs",
      "tests/file-size-limit.test.cjs",
      "tests/isolated.test.cjs",
      "tests/test-inventory.test.cjs",
    ]);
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
    const opaque = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { reaches } from "./.github/scripts/select-tests.mjs";
       console.log(JSON.stringify(${JSON.stringify(unknown)}.map(n => reaches("tests/" + n + ".test.cjs", []).opaque)));`,
      "static-fixture",
    ], { cwd: dir, encoding: "utf8" }));
    assert.deepEqual(opaque, unknown.map(() => true), "unvalidated paths must remain untraceable");
    for (const name of unknown) {
      assert.ok(!unrelated.includes(`tests/${name}.test.cjs`), `${name} does not reach an unrelated file`);
    }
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
    assert.ok(!leaf.includes("tests/dynamic.test.cjs"), "an opaque require alone does not reach the leaf");
    assert.ok(leaf.includes("tests/mixed.test.cjs"), "static helper plus dynamic require");
    assert.ok(!leaf.includes("tests/viaLoader.test.cjs"), "an opaque source loader does not reach the leaf");
    assert.ok(pick("src/lib/loader.ts").includes("tests/viaLoader.test.cjs"), "the opaque loader itself remains reachable");
    assert.ok(pick("tests/helpers/loadTs.cjs").includes("tests/shimHelperDynamic.test.cjs"), "an opaque helper's callers still run when it changes");
    assert.ok(!leaf.includes("tests/join.test.cjs"), "unrelated test is skipped");
    const viaShim = pick("src/lib/shimTarget.ts");
    assert.ok(viaShim.includes("tests/shimLiteral.test.cjs"), "literal loader path is traced");
    assert.ok(viaShim.includes("tests/shimHelper.test.cjs"), "loader in a test helper is traced");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimLiteral.test.cjs"), "shim test is not always-selected");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimHelper.test.cjs"), "helper shim test is not always-selected");
    const otherPick = pick("src/lib/other.ts");
    assert.ok(!otherPick.includes("tests/shimSecond.test.cjs"), "a non-first parameter does not make unrelated files reachable");
    assert.ok(!otherPick.includes("tests/shimGone.test.cjs"), "deleted-target test is traced, not always-selected");
    assert.ok(pick("tests/helpers/gone.ts").includes("tests/shimGone.test.cjs"), "deleted helper-relative target selects the test");
    assert.ok(pick("tests/helpers/b/t.ts").includes("tests/shimDirs.test.cjs"), "late loader dir re-validates earlier calls");
    assert.ok(!otherPick.includes("tests/shimAnon.test.cjs"), "an anonymous exported loader does not reach unrelated files");
    assert.ok(!otherPick.includes("tests/shimNested.test.cjs"), "an unknown nested loader call does not reach unrelated files");
    assert.ok(!otherPick.includes("tests/shimRelMissing.test.cjs"), "an unresolved literal does not reach unrelated files");
    assert.ok(!otherPick.includes("tests/shimRel.test.cjs"), "helper-relative literal is traced, not always-selected");
    assert.ok(pick("tests/helpers/relTarget.ts").includes("tests/shimRel.test.cjs"), "literal resolved from the helper dir");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimRef.test.cjs"), "a loader reference does not reach unrelated files");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimAlias.test.cjs"), "a loader alias does not reach unrelated files");
    assert.ok(viaShim.includes("tests/shimNs.test.cjs"), "namespace call h.loader('lit') is traced");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimNs.test.cjs"), "namespace call is not always-selected");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimDynamic.test.cjs"), "an opaque loader does not reach unrelated files");
    assert.ok(!pick("src/lib/other.ts").includes("tests/shimHelperDynamic.test.cjs"), "an opaque helper loader does not reach unrelated files");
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
    ["src/pages/api/notifications/access.ts", "tests/htpr-6992-route-contract.test.cjs"],
    ["src/lib/mcp/operations/comments/operation.ts", "tests/htpr-8376-comment-field-validation.test.cjs"],
    ["src/lib/mcp/operations/comments/operation.ts", "tests/htpr-8377-activity-newest-first.test.cjs"],
  ];
  for (const [route, host] of cases) {
    const selected = await select([route]);
    assert.notEqual(selected, "ALL");
    assert.ok(selected.includes(host), `${route} must select ${host}`);
  }
});

test("small source changes select fewer than 500 tests without an opaque baseline", async () => {
  const smoke = await select(["src/lib/productionSmoke/coreActions.ts"]);
  const trash = await select(["src/utils/controllers/trash/getByProjectId.ts"]);
  assert.notEqual(smoke, "ALL");
  assert.notEqual(trash, "ALL");
  const intersection = smoke.filter((file) => trash.includes(file));
  assert.ok(smoke.length < 500, `${smoke.length} smoke tests exceeds 500`);
  assert.ok(trash.length < 500, `${trash.length} trash tests exceeds 500`);
  assert.ok(intersection.length < 100, `${intersection.length} shared test files exceeds 100`);
});

test("flag definition changes still reach shared module-loader hosts", async () => {
  const { reaches } = await import(scriptUrl);
  const changed = "src/lib/flags/definitions/htpr-10572-stripe-request-id-prefix.ts";
  const host = "tests/htpr-10572-stripe-request-prefix-flag.test.cjs";
  const result = reaches(host, [changed]);
  assert.notEqual(result, null);
  assert.ok(result.hit.has(changed) || result.weak.has(changed));
  const selected = await select([changed]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes(host));
});

test("nested suites are discoverable, not just the flat tests dir", async () => {
  const selected = await select([
    "tests/security/getCount.test.ts",
    "src/lib/mcp/auth.ts",
  ]);
  assert.notEqual(selected, "ALL");
  assert.ok(selected.includes("tests/security/getCount.test.ts"));
});

test("a file referenced only by name, not by path, runs the full suite", async () => {
  const named = `src/lib/${"task-write"}${"-lock.ts"}`;
  assert.equal(await select([named]), "ALL");
});

test("a deleted test path never reaches the runner", async () => {
  const selected = await select([
    "tests/deleted-suite-qqz.test.cjs",
    "src/lib/mcp/auth.ts",
  ]);
  assert.notEqual(selected, "ALL");
  assert.ok(!selected.includes("tests/deleted-suite-qqz.test.cjs"));
});

test("an unreferenced file forces ALL even alongside a changed test", async () => {
  const unreferenced = `src/components/${"Unref"}${"erencedWidgetQqz"}.tsx`;
  assert.equal(await select(["tests/agent-slug.test.cjs", unreferenced]), "ALL");
});

test("a changed test file is always run", async () => {
  const selected = await select(["tests/agent-slug.test.cjs"]);
  assert.ok(Array.isArray(selected));
  assert.ok(selected.includes("tests/agent-slug.test.cjs"));
  assert.ok(selected.length < 100, `${selected.length} tests selected for a test-only change`);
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
    "tests/htpr-7652-ctrlj-enter-queue.test.cjs",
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
  put("src/lib/usesBarrel.ts", 'import { base } from "@/utils";\nimport { readdirSync } from "node:fs";\nexport const uses = base;\nreaddirSync("/tmp");\n');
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

test("a 30,000-character template literal does not overflow the stack", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-long-literal-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  try {
    put("scripts/test-inventory.mjs", fs.readFileSync(path.join(root, "scripts/test-inventory.mjs"), "utf8"));
    put(".github/scripts/select-tests.mjs", fs.readFileSync(path.join(root, ".github/scripts/select-tests.mjs"), "utf8"));
    put("src/lib/example.ts", "export const example = 1;\n");
    put("tests/huge-template.test.cjs", `require("../src/lib/example.ts");\nconst BLOB = \`${"x".repeat(30000)}\`;\n`);
    const output = execFileSync(process.execPath, [".github/scripts/select-tests.mjs", "src/lib/example.ts"], { cwd: dir, encoding: "utf8" }).trim();
    assert.ok(output === "ALL" || output.split("\n").includes("tests/huge-template.test.cjs"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a test added by the same PR does not count as coverage", async () => {
  const selected = await select([
    "tests/select-tests.test.cjs",
    "src/lib/select-tests-fixture-qqz.ts",
  ]);
  assert.equal(selected, "ALL");
});

test("path lookup follows links, index files and extensions, and skips missing directories", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-lookup-"));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  try {
    for (const file of ["scripts/test-inventory.mjs", ".github/scripts/select-tests.mjs"]) {
      put(file, fs.readFileSync(path.join(root, file), "utf8"));
    }
    put("src/lib/leaf.ts", "export const leaf = 1;\n");
    put("src/lib/dir/index.ts", 'export { leaf } from "../leaf";\n');
    fs.symlinkSync("dir", path.join(dir, "src/lib/linked"));
    put("src/lib/middle.ts", 'export { leaf } from "./leaf";\n');
    fs.symlinkSync("middle.ts", path.join(dir, "src/lib/alias.ts"));
    fs.symlinkSync("gone.ts", path.join(dir, "src/lib/broken.ts"));
    put("tests/index.test.cjs", 'require("../src/lib/dir");\n');
    put("tests/linked.test.cjs", 'require("../src/lib/linked");\n');
    put("tests/alias.test.cjs", 'require("../src/lib/alias");\n');
    put("tests/missing.test.cjs", 'require("../src/gone/leaf");\nrequire("../src/lib/broken");\n');
    for (let i = 0; i < 10; i++) put(`tests/unrelated${i}.test.cjs`, "module.exports = 1;\n");
    const output = execFileSync(process.execPath, [".github/scripts/select-tests.mjs", "src/lib/leaf.ts"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(output.trim().split("\n"), ["tests/alias.test.cjs", "tests/index.test.cjs", "tests/linked.test.cjs"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
