const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Linter } = require("eslint");
const tsParser = require("@typescript-eslint/parser");

const root = path.join(__dirname, "..");
const ruleId = "api-boundary-schema/require-parsed-json";
const message =
  "Parse request JSON at the API boundary with a Zod schema (.safeParse) instead of trusting raw req.json().";

async function lint(source, file) {
  const { apiBoundarySchemaLintConfig } = await import("../eslint-local-rules/api-boundary-schema.mjs");
  const config = [
    { files: ["**/*.{ts,tsx}"], languageOptions: { parser: tsParser } },
    apiBoundarySchemaLintConfig,
  ];
  const messages = new Linter().verify(source, config, {
    filename: path.join(root, file),
    allowInlineConfig: false,
  });
  assert.deepEqual(messages.filter((entry) => entry.fatal), [], file);
  return messages;
}

test("new route calling req.json without a schema fails", async () => {
  const messages = await lint(
    "export async function POST(req: Request) {\n  const body = await req.json();\n  return Response.json(body);\n}",
    "src/app/api/example-new/route.ts",
  );
  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, ruleId);
  assert.equal(messages[0].message, message);
});

test("new route parsing with zod safeParse passes", async () => {
  const messages = await lint(
    'import { z } from "zod";\nconst schema = z.object({ name: z.string() });\nexport async function POST(req: Request) {\n  const parsed = schema.safeParse(await req.json());\n  if (!parsed.success) return new Response(null, { status: 400 });\n  return Response.json(parsed.data);\n}',
    "src/app/api/example-parsed/route.ts",
  );
  assert.deepEqual(messages, []);
});

test("new route without req.json passes", async () => {
  const messages = await lint(
    "export async function GET() {\n  return Response.json({ ok: true });\n}",
    "src/app/api/example-get/route.ts",
  );
  assert.deepEqual(messages, []);
});

test("baseline-listed route exceeding its allowance fails", async () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "eslint-local-rules/api-boundary-schema-baseline.json"), "utf8"),
  );
  const [file, count] = Object.entries(baseline)[0];
  const calls = Array.from({ length: count + 1 }, (_, index) => `  const body${index} = await req.json();`);
  const source = [
    "export async function POST(req: Request) {",
    ...calls,
    "  return Response.json({});",
    "}",
  ].join("\n");
  const messages = await lint(source, file);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, ruleId);
  assert.equal(messages[0].message, message);
});

test("every baseline entry exists on disk with a positive integer count", () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, "eslint-local-rules/api-boundary-schema-baseline.json"), "utf8"),
  );
  const entries = Object.entries(baseline);
  assert.ok(entries.length > 0);
  for (const [file, count] of entries) {
    assert.ok(fs.existsSync(path.join(root, file)), file);
    assert.ok(Number.isInteger(count) && count > 0, file);
  }
  assert.deepEqual(Object.keys(baseline), Object.keys(baseline).sort());
});
