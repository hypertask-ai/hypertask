const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const { resolve } = require("node:path");
const { Linter, ESLint } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/no-raw-toast-error.mjs");
const baseline = JSON.parse(fs.readFileSync(resolve(root, "eslint-local-rules/no-raw-toast-error-baseline.json"), "utf8"));

async function lint(code, filename) {
  const { noRawToastErrorLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(
    code,
    [
      {
        files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
        languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      },
      noRawToastErrorLintConfig,
    ],
    { filename: resolve(root, filename), allowInlineConfig: false },
  );
}

test("the baseline is sorted, positive, and never lists the migrated board creation or the handler", () => {
  const files = Object.keys(baseline);
  assert.deepEqual(files, [...files].sort());
  assert.ok(Object.values(baseline).every((count) => Number.isInteger(count) && count > 0));
  assert.ok(Object.values(baseline).reduce((total, count) => total + count, 0) <= 385);
  assert.equal(baseline["src/app/[...boardURL]/NoBoardsEmptyState.tsx"], undefined);
  assert.equal(baseline["src/lib/errors/userError.ts"], undefined);
});

test("rejects a new raw toast.error and names notifyError", async () => {
  for (const code of [
    'import toast from "react-hot-toast";\ntoast.error("Something went wrong");',
    'import { toast } from "react-hot-toast";\nexport function save() { try { run(); } catch { toast.error("Could not save", { id: "save" }); } }',
    'import toast from "react-hot-toast";\nconst C = () => <button onClick={() => toast.error("x")}>x</button>;\nexport default C;',
  ]) {
    const messages = await lint(code, "src/components/NewFeature/NewFeature.tsx");
    assert.equal(messages.length, 1, code);
    assert.equal(messages[0].ruleId, "no-raw-toast-error/notifyError");
    assert.match(messages[0].message, /notifyError/);
    assert.match(messages[0].message, /@\/lib\/errors\/userError/);
  }
});

test("allows notifyError, other toast calls, and the handler file itself", async () => {
  assert.deepEqual(
    await lint('import { notifyError } from "@/lib/errors/userError";\nimport toast from "react-hot-toast";\nnotifyError(new Error("x"), { action: "a", fallback: "b" });\ntoast.success("Saved");', "src/components/NewFeature/NewFeature.tsx"),
    [],
  );
  assert.deepEqual(await lint('import toast from "react-hot-toast";\ntoast.error("x");', "src/lib/errors/userError.ts"), []);
  assert.deepEqual(await lint('toast.error("x");', "scripts/outside-src.ts"), []);
});

test("a baselined file keeps its allowance but cannot add one more raw toast.error", async () => {
  const [file, count] = Object.entries(baseline).find(([, allowance]) => allowance >= 2);
  const calls = (n) => Array.from({ length: n }, (_, index) => `toast.error("legacy ${index}");`).join("\n");
  assert.deepEqual(await lint(`import toast from "react-hot-toast";\n${calls(count)}`, file), []);
  const messages = await lint(`import toast from "react-hot-toast";\n${calls(count + 1)}`, file);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].line, count + 2);
});

test("real ESLint config enforces the rule and the migrated board creation passes", async () => {
  const eslint = new ESLint({ cwd: root });
  const filePath = resolve(root, "src/app/[...boardURL]/NoBoardsEmptyState.tsx");
  const config = await eslint.calculateConfigForFile(filePath);
  assert.equal(config.rules["no-raw-toast-error/notifyError"][0], 2);
  const [result] = await eslint.lintText(fs.readFileSync(filePath, "utf8"), { filePath });
  assert.deepEqual(result.messages.filter((message) => message.ruleId === "no-raw-toast-error/notifyError"), []);
});
